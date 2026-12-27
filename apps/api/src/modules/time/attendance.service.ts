import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  checkLocation,
  coverageOn,
  type LeaveSession,
  type LocationProblem,
  summarizeDays,
  zonedDate,
} from '@hrm/business-rules';
import {
  type AttendanceDayItem,
  type AttendanceRangeItem,
  type AttendanceStatusValue,
  type AttendanceSummaryItem,
  ErrorCode,
  type KioskToken,
  type PaginatedResult,
  PERMISSIONS,
  type PunchImportResult,
  type PunchItem,
  type RegularizationItem,
  type TodayAttendance,
} from '@hrm/shared-types';
import type {
  attendanceSummaryQuerySchema,
  decisionSchema,
  manualPunchSchema,
  punchImportSchema,
  punchSchema,
  regularizationSchema,
} from '@hrm/validation';
import type { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppException } from '../../common/http/app.exception.js';
import { paginate, skipTake } from '../../common/pagination.js';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, can } from '../access/principal.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { employeeRefSelect, toEmployeeRef } from '../employees/employee-mapper.js';
import {
  addDays,
  employeeScopeWhere,
  inForceWhere,
  isoDate,
  toDate,
  todayIso,
} from '../employees/employee-scope.js';
import { KioskTokens } from './kiosk-token.js';
import {
  approvedPeriods,
  dayConflict,
  lockEmployee,
  mapTimeWriteError,
  workDateOf,
} from './time-conflicts.js';
import {
  employeeShifts,
  evaluateRange,
  isSelfSubject,
  loadSubject,
  selfEmployeeId,
  type Subject,
  subjectOf,
} from './time-context.js';
import { timeSettings } from './time-settings.service.js';

const P = PERMISSIONS;
const DUPLICATE_WINDOW_MS = 60_000;
/** Device clocks may run slightly ahead of the server. */
const CLOCK_SKEW_MS = 2 * 60_000;
/** How far back an employee may ask to regularize (product limit, not a legal rule). */
export const REGULARIZATION_MAX_AGE_DAYS = 60;

const ON_LEAVE = (date: string) =>
  `You are on approved leave on ${date}. Cancel the leave or ask your manager before clocking in.`;
const METHOD_LABEL = { WEB: 'the web', MOBILE: 'the mobile app', QR: 'the kiosk QR code' } as const;
const NO_PLACE = { latitude: null, longitude: null, accuracyMeters: null, locatedAt: null };
const distanceText = (m: number) =>
  m < 1000 ? `${String(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;

const punchSelect = {
  id: true,
  punchedAt: true,
  direction: true,
  source: true,
  latitude: true,
  longitude: true,
  note: true,
  capturedOffline: true,
  workMode: true,
  distanceMeters: true,
  accuracyMeters: true,
} as const;

/**
 * `precise` includes where the punch was made. Only the employee and people who may manage
 * attendance see it; others see whether it was made at the office.
 */
function toPunch(
  p: Prisma.AttendancePunchGetPayload<{ select: typeof punchSelect }>,
  precise: boolean,
): PunchItem {
  return {
    id: p.id,
    punchedAt: p.punchedAt.toISOString(),
    direction: p.direction,
    source: p.source,
    latitude: precise && p.latitude ? p.latitude.toFixed(6) : null,
    longitude: precise && p.longitude ? p.longitude.toFixed(6) : null,
    note: p.note,
    capturedOffline: p.capturedOffline,
    workMode: p.workMode,
    distanceMeters: precise ? p.distanceMeters : null,
    accuracyMeters: precise ? p.accuracyMeters : null,
  };
}

type Method = 'WEB' | 'MOBILE' | 'QR';
type Settings = Awaited<ReturnType<typeof timeSettings>>;

/** The attendance rules of the employee's branch location. */
interface Office {
  name: string;
  point: { latitude: number; longitude: number } | null;
  radiusMeters: number;
  methods: Method[];
}

const LOCATION_MESSAGE: Record<LocationProblem, string> = {
  MISSING: 'Your location is required to clock in. Allow location access and try again.',
  INVALID: 'Your device sent an invalid location. Turn location services on and try again.',
  STALE: 'Your location is out of date. Wait for a new position and try again.',
  INACCURATE:
    'Your location is not accurate enough. Move near a window or turn on precise location.',
  OUTSIDE: 'You are outside the area where you can clock in.',
};

/** Fields of a punch that describe where it was made. */
type Place = Pick<
  Prisma.AttendancePunchUncheckedCreateInput,
  | 'workMode'
  | 'latitude'
  | 'longitude'
  | 'distanceMeters'
  | 'accuracyMeters'
  | 'locatedAt'
  | 'branchId'
>;

const regSelect = {
  id: true,
  date: true,
  requestedIn: true,
  requestedOut: true,
  reason: true,
  status: true,
  decidedAt: true,
  decidedByUserId: true,
  decisionNote: true,
  createdAt: true,
  employee: { select: employeeRefSelect },
} as const;

@Injectable()
export class AttendanceService {
  private readonly kiosk: KioskTokens;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly notifications: NotificationsService,
  ) {
    this.kiosk = new KioskTokens(config.AUTH_JWT_SECRET);
  }

  // ------------------------------------------------------------------ self

  today(principal: AuthPrincipal): Promise<TodayAttendance> {
    return this.prisma.withTenant(async (tx) => {
      const s = await subjectOf(tx, await selfEmployeeId(tx, principal));
      if (!s) throw AppException.notFound('Employee');
      return this.todayOf(tx, s, principal.organizationId ?? '');
    });
  }

  private async todayOf(
    tx: TenantTransaction,
    s: Subject,
    organizationId: string,
  ): Promise<TodayAttendance> {
    const settings = await timeSettings(tx, organizationId);
    const today = zonedDate(new Date(), s.timeZone);
    const days = (await evaluateRange(tx, [s], today, today)).get(s.id) ?? [];
    const now = new Date();
    const workDate = await this.workDate(tx, s, now);
    const last = await this.lastInWorkDay(tx, s, now, workDate);
    const [leave, wfh, office] = await Promise.all([
      this.coverage(tx, 'LEAVE', s.id, workDate.date),
      this.coverage(tx, 'WFH', s.id, workDate.date),
      this.officeOf(tx, s.attributes.branchId ?? null, settings),
    ]);
    const geofence = settings.geofenceEnabled && !wfh;
    const permits = (m: Method, enabled: boolean) =>
      enabled &&
      (wfh === 'FULL' ? m !== 'QR' : !office?.methods.length || office.methods.includes(m));
    const punches = await tx.attendancePunch.findMany({
      where: {
        employeeId: s.id,
        punchedAt: { gte: toDate(addDays(today, -1)), lt: toDate(addDays(today, 2)) },
      },
      orderBy: { punchedAt: 'asc' },
      select: punchSelect,
    });
    return {
      day: days[0] ?? blankDay(today),
      punches: punches.map((p) => toPunch(p, true)),
      nextDirection: last?.direction === 'IN' ? 'OUT' : 'IN',
      timeZone: s.timeZone,
      allowed: {
        web: permits('WEB', settings.webPunchEnabled),
        mobile: permits('MOBILE', settings.mobilePunchEnabled),
        qr: permits('QR', settings.qrPunchEnabled),
        geolocationRequired: (settings.geolocationRequired && !wfh) || geofence,
        geofence,
        office: office ? { name: office.name, radiusMeters: office.radiusMeters } : null,
        maxAccuracyMeters: settings.locationMaxAccuracyMeters,
        offlineMaxHours: settings.offlinePunchMaxHours,
      },
      blockedReason: leave === 'FULL' ? ON_LEAVE(workDate.date) : null,
    };
  }

  // ------------------------------------------------------------------ rules of a work day

  /** The work day an instant belongs to, and whether a shift defines it. */
  private async workDate(tx: TenantTransaction, s: Subject, at: Date) {
    const local = zonedDate(at, s.timeZone);
    const shifts = await employeeShifts(tx, [s.id], addDays(local, -1), addDays(local, 1));
    const date = workDateOf(at, s.timeZone, (d) => shifts(s.id, d).shift);
    return { date, hasShift: shifts(s.id, date).shift !== null };
  }

  /**
   * The latest punch of the same work day before `at`. Without a shift there is no window to
   * tell a late clock-out from a new day, so the previous 24 hours count.
   */
  private async lastInWorkDay(
    tx: TenantTransaction,
    s: Subject,
    at: Date,
    workDate: { date: string; hasShift: boolean },
  ) {
    const last = await tx.attendancePunch.findFirst({
      where: {
        employeeId: s.id,
        punchedAt: { gte: new Date(at.getTime() - 36 * 3_600_000), lte: at },
      },
      orderBy: { punchedAt: 'desc' },
      select: { direction: true, punchedAt: true, workDate: true },
    });
    if (!last) return null;
    if (!workDate.hasShift)
      return at.getTime() - last.punchedAt.getTime() <= 24 * 3_600_000 ? last : null;
    const date = last.workDate
      ? isoDate(last.workDate)
      : (await this.workDate(tx, s, last.punchedAt)).date;
    return date === workDate.date ? last : null;
  }

  private async coverage(
    tx: TenantTransaction,
    kind: 'LEAVE' | 'WFH',
    employeeId: string,
    date: string,
  ) {
    return coverageOn(date, await approvedPeriods(tx, kind, employeeId, date, date));
  }

  /** Attendance rules of a branch: its location's radius and methods, else the defaults. */
  private async officeOf(
    tx: TenantTransaction,
    branchId: string | null,
    settings: Settings,
  ): Promise<Office | null> {
    if (!branchId) return null;
    const branch = await tx.branch.findFirst({
      where: { id: branchId },
      select: {
        name: true,
        location: {
          select: {
            latitude: true,
            longitude: true,
            attendanceRadiusMeters: true,
            attendanceMethods: true,
          },
        },
      },
    });
    if (!branch) return null;
    const l = branch.location;
    return {
      name: branch.name,
      point:
        l?.latitude && l.longitude
          ? { latitude: l.latitude.toNumber(), longitude: l.longitude.toNumber() }
          : null,
      radiusMeters: l?.attendanceRadiusMeters ?? settings.geofenceRadiusMeters,
      methods: (l?.attendanceMethods ?? []) as Method[],
    };
  }

  /**
   * Decides where a web or mobile punch was made, or refuses it. On a work-from-home day no
   * position is needed and none is kept.
   */
  private async place(
    tx: TenantTransaction,
    s: Subject,
    settings: Settings,
    input: z.output<typeof punchSchema>,
    at: Date,
    wfh: LeaveSession | null,
  ): Promise<Place> {
    if (wfh === 'FULL') return { workMode: 'WFH' };
    const branchId = s.attributes.branchId ?? null;
    const office = await this.officeOf(tx, branchId, settings);
    if (office?.methods.length && !office.methods.includes(input.source) && !wfh)
      throw AppException.forbidden(
        `${office.name} does not allow clocking in from ${input.source === 'WEB' ? 'the web' : 'the mobile app'}; use ${office.methods.map((m) => METHOD_LABEL[m]).join(' or ')}`,
      );
    const fix =
      input.latitude !== undefined && input.longitude !== undefined
        ? {
            latitude: Number(input.latitude),
            longitude: Number(input.longitude),
            accuracyMeters: input.accuracy ?? null,
            measuredAt: input.locatedAt ? new Date(input.locatedAt) : null,
          }
        : null;
    const kept: Place = {
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      accuracyMeters: input.accuracy === undefined ? null : Math.round(input.accuracy),
      locatedAt: fix?.measuredAt ?? null,
    };
    const enforced = settings.geofenceEnabled && !wfh;
    if (!enforced && settings.geolocationRequired && !fix && !wfh)
      throw AppException.badRequest(LOCATION_MESSAGE.MISSING, 'latitude');
    if (enforced && !office?.point)
      throw AppException.conflict(
        office
          ? `No office location is set up for ${office.name}. Ask HR to add its coordinates, or use the kiosk QR code.`
          : 'You are not assigned to a branch, so your location cannot be checked. Ask HR to assign one.',
      );
    if (!office?.point)
      return { ...kept, workMode: wfh ? 'WFH' : 'UNVERIFIED', ...(wfh ? NO_PLACE : {}) };
    const check = checkLocation(
      fix,
      {
        office: office.point,
        radiusMeters: office.radiusMeters,
        maxAccuracyMeters: settings.locationMaxAccuracyMeters,
        maxAgeSeconds: settings.locationMaxAgeSeconds,
      },
      at,
    );
    if (!check.problem)
      return { ...kept, workMode: 'OFFICE', distanceMeters: check.distanceMeters, branchId };
    // On a half work-from-home day the punch may be made from either place.
    if (wfh) return { workMode: 'WFH' };
    if (enforced) {
      const detail =
        check.problem === 'OUTSIDE'
          ? ` You are ${distanceText(check.distanceMeters ?? 0)} from ${office.name}; the limit is ${String(office.radiusMeters)} m.`
          : check.problem === 'INACCURATE'
            ? ` It is accurate to ${String(Math.round(input.accuracy ?? 0))} m; ${String(settings.locationMaxAccuracyMeters)} m or better is needed.`
            : '';
      const message = LOCATION_MESSAGE[check.problem] + detail;
      throw new AppException(ErrorCode.VALIDATION_FAILED, message, HttpStatus.BAD_REQUEST, [
        { path: 'latitude', message, code: `LOCATION_${check.problem}` },
      ]);
    }
    return { ...kept, workMode: 'UNVERIFIED', distanceMeters: check.distanceMeters };
  }

  punch(
    principal: AuthPrincipal,
    input: z.output<typeof punchSchema>,
    ipAddress: string | undefined,
  ): Promise<TodayAttendance> {
    const organizationId = principal.organizationId ?? '';
    return this.prisma.withTenant(async (tx) => {
      const employeeId = await selfEmployeeId(tx, principal);
      // Serialize punches of one employee (toggle direction and duplicate checks).
      await lockEmployee(tx, employeeId);
      const s = await subjectOf(tx, employeeId);
      // A retried punch (same client id) is recorded once: answer with today as it stands.
      if (input.clientPunchId) {
        const seen = await tx.attendancePunch.findFirst({
          where: { clientPunchId: input.clientPunchId },
          select: { employeeId: true },
        });
        if (seen) {
          if (seen.employeeId !== employeeId || !s)
            throw AppException.conflict('Duplicate punch id');
          return this.todayOf(tx, s, organizationId);
        }
      }
      if (!s) throw AppException.notFound('Employee');
      if (s.status === 'SEPARATED') throw AppException.forbidden('Your employment has ended');
      const now = Date.now();
      const settings0 = await timeSettings(tx, organizationId);
      let punchedAt = new Date(now);
      if (input.capturedAt) {
        const at = Date.parse(input.capturedAt);
        if (settings0.offlinePunchMaxHours === 0)
          throw AppException.forbidden('Offline clock-in is disabled; clock in again now');
        if (at > now + CLOCK_SKEW_MS)
          throw AppException.badRequest('The punch time is in the future', 'capturedAt');
        if (now - at > settings0.offlinePunchMaxHours * 3_600_000)
          throw AppException.badRequest(
            `Offline punches older than ${String(settings0.offlinePunchMaxHours)} hours are not accepted; ask for a regularization`,
            'capturedAt',
          );
        punchedAt = new Date(Math.min(at, now));
      }
      const workDate = await this.workDate(tx, s, punchedAt);
      if (workDate.date < s.dateOfJoining)
        throw AppException.badRequest('You can clock in from your joining date', 'direction');
      const settings = settings0;

      let source: 'WEB' | 'MOBILE' | 'QR' = input.source;
      let branchId: string | null = null;
      if (input.qrToken) {
        if (!settings.qrPunchEnabled) throw AppException.forbidden('QR clock-in is disabled');
        const claims = this.kiosk.verify(input.qrToken, settings.qrRotationSeconds);
        if (claims?.organizationId !== organizationId)
          throw AppException.badRequest('The QR code has expired — scan it again', 'qrToken');
        source = 'QR';
        branchId = claims.branchId;
      } else if (source === 'WEB' && !settings.webPunchEnabled) {
        throw AppException.forbidden('Clocking in from the web is disabled; use the kiosk QR code');
      } else if (source === 'MOBILE' && !settings.mobilePunchEnabled) {
        throw AppException.forbidden('Clocking in from the mobile app is disabled');
      }
      if ((await this.coverage(tx, 'LEAVE', s.id, workDate.date)) === 'FULL')
        throw dayConflict(ON_LEAVE(workDate.date), 'LEAVE_CONFLICT');
      const wfh = await this.coverage(tx, 'WFH', s.id, workDate.date);
      let place: Place;
      if (source === 'QR') {
        if (wfh === 'FULL')
          throw dayConflict(
            `You have approved work from home on ${workDate.date}. Cancel it to clock in at the office, or clock in from the app.`,
            'WFH_CONFLICT',
            'qrToken',
          );
        const kiosk = await this.officeOf(tx, branchId, settings);
        if (kiosk?.methods.length && !kiosk.methods.includes('QR'))
          throw AppException.forbidden(`${kiosk.name} does not allow QR clock-in`);
        place = { workMode: 'OFFICE', branchId };
      } else {
        place = await this.place(tx, s, settings, input, punchedAt, wfh);
      }

      const last = await this.lastInWorkDay(tx, s, punchedAt, workDate);
      const direction = input.direction ?? (last?.direction === 'IN' ? 'OUT' : 'IN');
      if (last) {
        const at = new Intl.DateTimeFormat('en-GB', {
          timeZone: s.timeZone,
          hour: '2-digit',
          minute: '2-digit',
        }).format(last.punchedAt);
        const verb = last.direction === 'IN' ? 'in' : 'out';
        if (last.direction === direction)
          throw dayConflict(`You already clocked ${verb} at ${at}`, 'DUPLICATE_PUNCH');
        // Without a direction a repeated request would flip in and out: treat it as a repeat.
        if (
          !input.direction &&
          punchedAt.getTime() - last.punchedAt.getTime() < DUPLICATE_WINDOW_MS
        )
          throw dayConflict(`You clocked ${verb} a moment ago, at ${at}`, 'DUPLICATE_PUNCH');
      }

      await tx.attendancePunch
        .create({
          data: {
            organizationId,
            employeeId,
            punchedAt,
            direction,
            source,
            ...place,
            workDate: toDate(workDate.date),
            ipAddress: ipAddress ?? null,
            recordedByUserId: principal.userId,
            clientPunchId: input.clientPunchId ?? null,
            capturedOffline: input.capturedAt !== undefined,
          },
        })
        .catch(mapTimeWriteError);
      return this.todayOf(tx, s, organizationId);
    });
  }

  // ------------------------------------------------------------------ ranges and summaries

  range(
    principal: AuthPrincipal,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<AttendanceRangeItem> {
    return this.prisma.withTenant(async (tx) => {
      const id = employeeId === 'self' ? await selfEmployeeId(tx, principal) : employeeId;
      const s = await loadSubject(
        tx,
        principal,
        id,
        employeeId === 'self' ? null : P.ATTENDANCE_RECORD_READ,
      );
      const days = (await evaluateRange(tx, [s], from, to)).get(s.id) ?? [];
      return {
        employee: s.ref,
        timeZone: s.timeZone,
        from,
        to,
        days,
        totals: summarizeDays(days.map(asDayResult)),
      };
    });
  }

  punches(
    principal: AuthPrincipal,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<PunchItem[]> {
    return this.prisma.withTenant(async (tx) => {
      const id = employeeId === 'self' ? await selfEmployeeId(tx, principal) : employeeId;
      const s = await loadSubject(
        tx,
        principal,
        id,
        employeeId === 'self' ? null : P.ATTENDANCE_RECORD_READ,
      );
      const precise =
        isSelfSubject(principal, s) || can(principal, P.ATTENDANCE_RECORD_MANAGE, s.attributes);
      const rows = await tx.attendancePunch.findMany({
        where: { employeeId: id, punchedAt: { gte: toDate(from), lt: toDate(addDays(to, 1)) } },
        orderBy: { punchedAt: 'asc' },
        select: punchSelect,
        take: 2000,
      });
      return rows.map((r) => toPunch(r, precise));
    });
  }

  /** Day overview of every employee the caller may see (scope), optionally filtered. */
  summary(
    principal: AuthPrincipal,
    q: z.output<typeof attendanceSummaryQuerySchema>,
  ): Promise<AttendanceSummaryItem> {
    const scope = employeeScopeWhere(principal, P.ATTENDANCE_RECORD_READ, q.date);
    return this.prisma.withTenant(async (tx) => {
      const empty: AttendanceSummaryItem = {
        date: q.date,
        counts: emptyCounts(),
        late: 0,
        missingPunches: 0,
        employees: [],
      };
      if (!scope) return empty;
      const placement: Prisma.EmploymentRecordWhereInput = {
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
        ...(q.branchId ? { branchId: q.branchId } : {}),
      };
      const rows = await tx.employee.findMany({
        where: {
          AND: [
            scope,
            { status: { not: 'SEPARATED' } },
            { dateOfJoining: { lte: toDate(q.date) } },
            Object.keys(placement).length
              ? { employmentRecords: { some: { AND: [inForceWhere(q.date), placement] } } }
              : {},
          ],
        },
        select: {
          id: true,
          employmentRecords: {
            where: inForceWhere(q.date),
            take: 1,
            orderBy: { effectiveFrom: 'desc' },
            select: { department: { select: { name: true } } },
          },
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
        take: 500,
      });
      const subjects = (await Promise.all(rows.map((r) => subjectOf(tx, r.id)))).filter(
        (x): x is Subject => !!x,
      );
      const days = await evaluateRange(tx, subjects, q.date, q.date);
      const out = { ...empty, counts: emptyCounts() };
      for (const s of subjects) {
        const d = days.get(s.id)?.[0];
        if (!d) continue;
        out.counts[d.status] += 1;
        if (d.lateMinutes > 0) out.late += 1;
        if (d.missingPunch) out.missingPunches += 1;
        out.employees.push({
          employee: s.ref,
          department:
            rows.find((r) => r.id === s.id)?.employmentRecords[0]?.department?.name ?? null,
          status: d.status,
          firstIn: d.firstIn,
          lastOut: d.lastOut,
          lateMinutes: d.lateMinutes,
          wfh: d.wfh,
        });
      }
      return out;
    });
  }

  // ------------------------------------------------------------------ HR punches

  manualPunch(
    principal: AuthPrincipal,
    employeeId: string,
    input: z.output<typeof manualPunchSchema>,
  ): Promise<PunchItem> {
    return this.prisma.withTenant(async (tx) => {
      const s = await loadSubject(tx, principal, employeeId, P.ATTENDANCE_RECORD_READ);
      if (!can(principal, P.ATTENDANCE_RECORD_MANAGE, s.attributes)) throw AppException.forbidden();
      if (isSelfSubject(principal, s))
        throw AppException.forbidden('You cannot record manual punches for yourself');
      const at = new Date(input.punchedAt);
      if (at.getTime() > Date.now() + 5 * 60_000)
        throw AppException.badRequest('Punches cannot be in the future', 'punchedAt');
      await lockEmployee(tx, employeeId);
      const { date } = await this.workDate(tx, s, at);
      if ((await this.coverage(tx, 'LEAVE', s.id, date)) === 'FULL')
        throw dayConflict(
          `Approved leave covers ${date}; cancel it first`,
          'LEAVE_CONFLICT',
          'punchedAt',
        );
      const wfh = await this.coverage(tx, 'WFH', s.id, date);
      const row = await tx.attendancePunch
        .create({
          data: {
            organizationId: principal.organizationId ?? '',
            employeeId,
            punchedAt: at,
            direction: input.direction,
            source: 'MANUAL',
            note: input.note,
            recordedByUserId: principal.userId,
            workDate: toDate(date),
            workMode: wfh === 'FULL' ? 'WFH' : 'UNVERIFIED',
          },
          select: punchSelect,
        })
        .catch((err: unknown) => {
          if ((err as { code?: string }).code === 'P2002')
            throw AppException.conflict('This punch already exists');
          return mapTimeWriteError(err);
        });
      await this.audit.record(tx, {
        action: 'attendance.manual_punch',
        entityType: 'attendance_punch',
        entityId: row.id,
        metadata: {
          employeeId,
          direction: input.direction,
          punchedAt: input.punchedAt,
          note: input.note,
        },
      });
      return toPunch(row, true);
    });
  }

  /**
   * Imports device punches (e.g. exported from biometric terminals). Idempotent: re-importing the
   * same punch is counted as a duplicate. Device push protocols are integrated in Phase 14.
   */
  importPunches(
    principal: AuthPrincipal,
    input: z.output<typeof punchImportSchema>,
  ): Promise<PunchImportResult> {
    return this.prisma.withTenant(async (tx) => {
      const numbers = [...new Set(input.punches.map((p) => p.employeeNumber))];
      const employees = await tx.employee.findMany({
        where: { employeeNumber: { in: numbers } },
        select: { id: true, employeeNumber: true, status: true },
      });
      const byNumber = new Map(employees.map((e) => [e.employeeNumber, e]));
      const errors: PunchImportResult['errors'] = [];
      const wanted: {
        row: number;
        employeeId: string;
        at: Date;
        punch: (typeof input.punches)[number];
      }[] = [];
      input.punches.forEach((p, row) => {
        const e = byNumber.get(p.employeeNumber);
        if (!e) return errors.push({ row, message: `Unknown employee number ${p.employeeNumber}` });
        if (Date.parse(p.punchedAt) > Date.now() + 5 * 60_000)
          return errors.push({ row, message: 'Punch is in the future' });
        wanted.push({ row, employeeId: e.id, at: new Date(p.punchedAt), punch: p });
      });
      // Already recorded punches are duplicates whatever happened to the day since.
      const ids = [...new Set(wanted.map((w) => w.employeeId))].sort();
      const key = (employeeId: string, at: Date, direction: string) =>
        `${employeeId}|${String(at.getTime())}|${direction}`;
      const known = new Set<string>();
      const data: Prisma.AttendancePunchCreateManyInput[] = [];
      if (wanted.length) {
        // One lock order for every import, so two imports cannot deadlock.
        await tx.$queryRaw`SELECT id FROM employees WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
        const times = wanted.map((w) => w.at.getTime());
        const min = new Date(times.reduce((a, b) => Math.min(a, b)));
        const max = new Date(times.reduce((a, b) => Math.max(a, b)));
        const existing = await tx.attendancePunch.findMany({
          where: { employeeId: { in: ids }, punchedAt: { gte: min, lte: max } },
          select: { employeeId: true, punchedAt: true, direction: true },
        });
        for (const p of existing) known.add(key(p.employeeId, p.punchedAt, p.direction));
        const from = addDays(isoDate(min), -2);
        const to = addDays(isoDate(max), 2);
        const shifts = await employeeShifts(tx, ids, from, to);
        for (const id of ids) {
          const s = await subjectOf(tx, id);
          if (!s) continue;
          const [leave, wfh] = await Promise.all([
            approvedPeriods(tx, 'LEAVE', id, from, to),
            approvedPeriods(tx, 'WFH', id, from, to),
          ]);
          for (const w of wanted.filter((x) => x.employeeId === id)) {
            const k = key(id, w.at, w.punch.direction);
            if (known.has(k)) continue;
            const date = workDateOf(w.at, s.timeZone, (d) => shifts(id, d).shift);
            const clash =
              coverageOn(date, leave) === 'FULL'
                ? 'leave'
                : coverageOn(date, wfh) === 'FULL'
                  ? 'work from home'
                  : null;
            if (clash) {
              errors.push({
                row: w.row,
                message: `Approved ${clash} covers ${date}; cancel it first`,
              });
              continue;
            }
            known.add(k);
            data.push({
              organizationId: principal.organizationId ?? '',
              employeeId: id,
              punchedAt: w.at,
              direction: w.punch.direction,
              source: 'BIOMETRIC_IMPORT',
              deviceLabel: w.punch.deviceLabel ?? null,
              recordedByUserId: principal.userId,
              workDate: toDate(date),
              workMode: 'OFFICE',
            });
          }
        }
        errors.sort((a, b) => a.row - b.row);
      }
      const { count } = data.length
        ? await tx.attendancePunch.createMany({ data, skipDuplicates: true })
        : { count: 0 };
      await this.audit.record(tx, {
        action: 'attendance.punches_imported',
        entityType: 'attendance_punch',
        metadata: { received: input.punches.length, imported: count, errors: errors.length },
      });
      return {
        imported: count,
        duplicates: input.punches.length - errors.length - count,
        errors,
      };
    });
  }

  // ------------------------------------------------------------------ kiosk

  kioskToken(principal: AuthPrincipal, branchId: string): Promise<KioskToken> {
    return this.prisma.withTenant(async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId },
        select: { id: true, code: true, name: true, companyId: true, status: true },
      });
      if (!branch || branch.status !== 'ACTIVE') throw AppException.notFound('Branch');
      if (
        !can(principal, P.ATTENDANCE_KIOSK_OPERATE, {
          companyId: branch.companyId,
          branchId: branch.id,
        })
      )
        throw AppException.forbidden();
      const settings = await timeSettings(tx, principal.organizationId ?? '');
      if (!settings.qrPunchEnabled)
        throw AppException.conflict('QR clock-in is disabled in attendance settings');
      const rotation = settings.qrRotationSeconds;
      const window = KioskTokens.windowOf(Date.now(), rotation);
      const token = this.kiosk.sign({
        organizationId: principal.organizationId ?? '',
        branchId,
        window,
      });
      const expiresAt = new Date((window + 2) * rotation * 1000);
      return {
        token,
        url: `${this.config.APP_WEB_URL.replace(/\/$/, '')}/attendance/qr?t=${encodeURIComponent(token)}`,
        expiresAt: expiresAt.toISOString(),
        rotatesInSeconds: Math.max(
          1,
          Math.ceil(((window + 1) * rotation * 1000 - Date.now()) / 1000),
        ),
        branch: { id: branch.id, code: branch.code, name: branch.name },
      };
    });
  }

  // ------------------------------------------------------------------ regularization

  requestRegularization(
    principal: AuthPrincipal,
    input: z.output<typeof regularizationSchema>,
  ): Promise<RegularizationItem> {
    return this.prisma.withTenant(async (tx) => {
      const s = await subjectOf(tx, await selfEmployeeId(tx, principal));
      if (!s) throw AppException.notFound('Employee');
      const today = zonedDate(new Date(), s.timeZone);
      if (input.date > today)
        throw AppException.badRequest('You cannot regularize a future day', 'date');
      if (input.date < addDays(today, -REGULARIZATION_MAX_AGE_DAYS))
        throw AppException.badRequest(
          `Requests are limited to the last ${String(REGULARIZATION_MAX_AGE_DAYS)} days`,
          'date',
        );
      if (input.date < s.dateOfJoining)
        throw AppException.badRequest('The day is before your joining date', 'date');
      // The times must belong to that day (night shifts may end the next morning).
      const inDate = zonedDate(new Date(input.requestedIn), s.timeZone);
      if (
        inDate !== input.date &&
        inDate !== addDays(input.date, 1) &&
        inDate !== addDays(input.date, -1)
      )
        throw AppException.badRequest('The in time must be on the selected day', 'requestedIn');
      if (Date.parse(input.requestedOut) > Date.now())
        throw AppException.badRequest('The out time cannot be in the future', 'requestedOut');
      await lockEmployee(tx, s.id);
      if ((await this.coverage(tx, 'LEAVE', s.id, input.date)) === 'FULL')
        throw dayConflict(`You are on approved leave on ${input.date}`, 'LEAVE_CONFLICT', 'date');
      const row = await tx.attendanceRegularization
        .create({
          data: {
            organizationId: principal.organizationId ?? '',
            employeeId: s.id,
            date: toDate(input.date),
            requestedIn: new Date(input.requestedIn),
            requestedOut: new Date(input.requestedOut),
            reason: input.reason,
            requestedByUserId: principal.userId,
          },
          select: regSelect,
        })
        .catch((err: unknown) => {
          if ((err as { code?: string }).code === 'P2002')
            throw AppException.conflictOn('A request for this day is already pending', 'date');
          throw err;
        });
      await this.audit.record(tx, {
        action: 'attendance.regularization_requested',
        entityType: 'attendance_regularization',
        entityId: row.id,
        metadata: { date: input.date },
      });
      await this.notifications.notify(tx, {
        employeeIds: [s.managerId],
        category: 'APPROVALS',
        type: 'approval.requested',
        title: 'Attendance correction waiting for your approval',
        body: `${s.ref.displayName} — ${input.date}`,
        link: '/me/approvals',
        entity: { type: 'ATTENDANCE_REGULARIZATION', id: row.id },
        actorMembershipId: principal.membershipId,
      });
      return this.toReg(tx, row);
    });
  }

  myRegularizations(principal: AuthPrincipal): Promise<RegularizationItem[]> {
    return this.prisma.withTenant(async (tx) => {
      const id = await selfEmployeeId(tx, principal);
      const rows = await tx.attendanceRegularization.findMany({
        where: { employeeId: id },
        orderBy: { date: 'desc' },
        take: 100,
        select: regSelect,
      });
      return Promise.all(rows.map((r) => this.toReg(tx, r)));
    });
  }

  cancelRegularization(principal: AuthPrincipal, id: string): Promise<RegularizationItem> {
    return this.prisma.withTenant(async (tx) => {
      const me = await selfEmployeeId(tx, principal);
      await lockEmployee(tx, me);
      const r = await tx.attendanceRegularization.findFirst({
        where: { id, employeeId: me },
        select: { status: true },
      });
      if (!r) throw AppException.notFound('Regularization');
      if (r.status !== 'PENDING')
        throw AppException.conflict('Only pending requests can be cancelled');
      const row = await tx.attendanceRegularization.update({
        where: { id },
        data: { status: 'CANCELLED' },
        select: regSelect,
      });
      await this.audit.record(tx, {
        action: 'attendance.regularization_cancelled',
        entityType: 'attendance_regularization',
        entityId: id,
      });
      await this.notifications.closeApprovals(tx, { type: 'ATTENDANCE_REGULARIZATION', id });
      return this.toReg(tx, row);
    });
  }

  listRegularizations(
    principal: AuthPrincipal,
    q: {
      status?: string | undefined;
      employeeId?: string | undefined;
      page: number;
      pageSize: number;
    },
  ): Promise<PaginatedResult<RegularizationItem>> {
    const scope = employeeScopeWhere(principal, P.ATTENDANCE_RECORD_READ, todayIso());
    if (!scope) return Promise.resolve(paginate([], 0, q));
    return this.prisma.withTenant(async (tx) => {
      const where: Prisma.AttendanceRegularizationWhereInput = {
        employee: scope,
        ...(q.status ? { status: q.status as 'PENDING' } : {}),
        ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.attendanceRegularization.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }],
          select: regSelect,
          ...skipTake(q),
        }),
        tx.attendanceRegularization.count({ where }),
      ]);
      return paginate(await Promise.all(rows.map((r) => this.toReg(tx, r))), total, q);
    });
  }

  /** Pending regularizations the caller may decide (reporting line or scoped permission). */
  async pendingForApprover(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    myEmployeeId: string | null,
  ) {
    const scope = employeeScopeWhere(principal, P.ATTENDANCE_RECORD_MANAGE, todayIso());
    const ors: Prisma.AttendanceRegularizationWhereInput[] = [];
    if (scope) ors.push({ employee: scope });
    if (myEmployeeId)
      ors.push({
        employee: {
          employmentRecords: {
            some: { AND: [inForceWhere(todayIso()), { managerId: myEmployeeId }] },
          },
        },
      });
    if (!ors.length) return [];
    const rows = await tx.attendanceRegularization.findMany({
      where: {
        status: 'PENDING',
        OR: ors,
        ...(myEmployeeId ? { employeeId: { not: myEmployeeId } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: regSelect,
      take: 200,
    });
    return Promise.all(rows.map((r) => this.toReg(tx, r)));
  }

  decideRegularization(
    principal: AuthPrincipal,
    id: string,
    input: z.output<typeof decisionSchema>,
  ): Promise<RegularizationItem> {
    return this.prisma.withTenant(async (tx) => {
      const owner = await tx.attendanceRegularization.findFirst({
        where: { id },
        select: { employeeId: true },
      });
      if (!owner) throw AppException.notFound('Regularization');
      await lockEmployee(tx, owner.employeeId);
      const r = await tx.attendanceRegularization.findFirst({
        where: { id },
        select: { employeeId: true, status: true, date: true },
      });
      if (!r) throw AppException.notFound('Regularization');
      const s = await subjectOf(tx, r.employeeId);
      if (!s) throw AppException.notFound('Regularization');
      const mine = principal.membershipId
        ? await tx.employee.findFirst({
            where: { membershipId: principal.membershipId },
            select: { id: true },
          })
        : null;
      const allowed =
        !isSelfSubject(principal, s) &&
        ((mine !== null && s.managerId === mine.id) ||
          can(principal, P.ATTENDANCE_RECORD_MANAGE, s.attributes));
      if (!allowed) {
        if (!can(principal, P.ATTENDANCE_RECORD_READ, s.attributes) && !isSelfSubject(principal, s))
          throw AppException.notFound('Regularization');
        throw AppException.forbidden('You cannot decide this request');
      }
      if (r.status !== 'PENDING')
        throw AppException.conflict('This request has already been decided');
      const date = isoDate(r.date);
      if (
        input.decision === 'APPROVED' &&
        (await this.coverage(tx, 'LEAVE', s.id, date)) === 'FULL'
      )
        throw dayConflict(
          `Approved leave covers ${date}; reject this correction`,
          'LEAVE_CONFLICT',
        );
      await this.notifications.closeApprovals(tx, { type: 'ATTENDANCE_REGULARIZATION', id });
      const row = await tx.attendanceRegularization
        .update({
          where: { id },
          data: {
            status: input.decision,
            decidedByUserId: principal.userId,
            decidedAt: new Date(),
            decisionNote: input.note ?? null,
          },
          select: regSelect,
        })
        .catch(mapTimeWriteError);
      await this.audit.record(tx, {
        action:
          input.decision === 'APPROVED'
            ? 'attendance.regularization_approved'
            : 'attendance.regularization_rejected',
        entityType: 'attendance_regularization',
        entityId: id,
        metadata: { employeeId: r.employeeId, date: isoDate(r.date) },
      });
      await this.notifications.notify(tx, {
        employeeIds: [r.employeeId],
        category: 'REQUESTS',
        type: 'request.decided',
        title: `Your attendance correction was ${input.decision === 'APPROVED' ? 'approved' : 'rejected'}`,
        body: [isoDate(r.date), input.note ? `Note: ${input.note}` : null]
          .filter(Boolean)
          .join(' — '),
        link: '/me/attendance',
        entity: { type: 'ATTENDANCE_REGULARIZATION', id },
        actorMembershipId: principal.membershipId,
      });
      return this.toReg(tx, row);
    });
  }

  private async toReg(
    tx: TenantTransaction,
    r: Prisma.AttendanceRegularizationGetPayload<{ select: typeof regSelect }>,
  ): Promise<RegularizationItem> {
    const decider = r.decidedByUserId
      ? await tx.membership.findFirst({
          where: { userId: r.decidedByUserId },
          select: { user: { select: { fullName: true } } },
        })
      : null;
    return {
      id: r.id,
      employee: toEmployeeRef(r.employee) as RegularizationItem['employee'],
      date: isoDate(r.date),
      requestedIn: r.requestedIn.toISOString(),
      requestedOut: r.requestedOut.toISOString(),
      reason: r.reason,
      status: r.status,
      decidedBy: decider?.user.fullName ?? null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

function emptyCounts(): Record<AttendanceStatusValue, number> {
  return { PRESENT: 0, HALF_DAY: 0, ABSENT: 0, ON_LEAVE: 0, WEEKLY_OFF: 0, HOLIDAY: 0, PENDING: 0 };
}

function blankDay(date: string): AttendanceDayItem {
  return {
    date,
    status: 'PENDING',
    leave: null,
    wfh: null,
    holidayName: null,
    shift: null,
    scheduledStart: null,
    scheduledEnd: null,
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
    lateMinutes: 0,
    earlyExitMinutes: 0,
    overtimeMinutes: 0,
    missingPunch: false,
    workedOnOffDay: false,
    regularized: false,
    pendingRegularization: false,
  };
}

/** Adapter for `summarizeDays` (only status and minute fields are read). */
function asDayResult(d: AttendanceDayItem) {
  return {
    date: d.date,
    status: d.status,
    scheduledStart: null,
    scheduledEnd: null,
    firstIn: null,
    lastOut: null,
    workedMinutes: d.workedMinutes,
    lateMinutes: d.lateMinutes,
    earlyExitMinutes: d.earlyExitMinutes,
    overtimeMinutes: d.overtimeMinutes,
    missingPunch: d.missingPunch,
    workedOnOffDay: d.workedOnOffDay,
    regularized: d.regularized,
  };
}
