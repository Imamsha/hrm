/**
 * Conflict and location rules shared by leave, work-from-home and attendance (ADR-025). Pure:
 * the API evaluates them under a per-employee lock and the database enforces the same half-day
 * ranges with an exclusion constraint.
 */
import type { LeaveSession } from './attendance.js';

export interface TimePeriod {
  startDate: string;
  endDate: string;
  startSession: LeaveSession;
  endSession: LeaveSession;
}

const EPOCH = Date.UTC(2000, 0, 1);
const dayNumber = (iso: string) =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - EPOCH) / 86_400_000);

/**
 * Half-day slots covered by a period, as a half-open integer range: two slots per calendar day
 * counted from 2000-01-01 (morning, afternoon). Mirrors `app.half_day_slots` in the database.
 * A single-day period is described by its start session alone.
 */
export function halfDaySlots(p: TimePeriod): { from: number; to: number } {
  const single = p.startDate === p.endDate;
  const end = single ? p.startSession : p.endSession;
  return {
    from: dayNumber(p.startDate) * 2 + (p.startSession === 'SECOND_HALF' ? 1 : 0),
    to: dayNumber(p.endDate) * 2 + (end === 'FIRST_HALF' ? 1 : 2),
  };
}

/** True when two periods share at least one half day. */
export function periodsOverlap(a: TimePeriod, b: TimePeriod): boolean {
  const x = halfDaySlots(a);
  const y = halfDaySlots(b);
  return x.from < y.to && y.from < x.to;
}

/** Which part of `date` the periods cover together: null, one half, or the full day. */
export function coverageOn(date: string, periods: readonly TimePeriod[]): LeaveSession | null {
  const morning = dayNumber(date) * 2;
  const slots = periods.map(halfDaySlots);
  const am = slots.some((s) => s.from <= morning && morning < s.to);
  const pm = slots.some((s) => s.from <= morning + 1 && morning + 1 < s.to);
  if (am && pm) return 'FULL';
  return am ? 'FIRST_HALF' : pm ? 'SECOND_HALF' : null;
}

const HALF: Record<LeaveSession, string> = {
  FULL: '',
  FIRST_HALF: ' (first half)',
  SECOND_HALF: ' (second half)',
};

/** `2027-01-05 (first half)` or `2027-01-05 to 2027-01-07`, for messages. */
export function describePeriod(p: TimePeriod): string {
  if (p.startDate === p.endDate) return `${p.startDate}${HALF[p.startSession]}`;
  return `${p.startDate}${HALF[p.startSession]} to ${p.endDate}${HALF[p.endSession]}`;
}

// ------------------------------------------------------------------------------ location

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres (haversine); accurate to well under 1% at office scale. */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface LocationFix extends GeoPoint {
  /** Radius of uncertainty reported by the device, in metres. */
  accuracyMeters: number | null;
  /** When the device measured the position. */
  measuredAt: Date | null;
}

export interface GeofencePolicy {
  office: GeoPoint;
  radiusMeters: number;
  maxAccuracyMeters: number;
  maxAgeSeconds: number;
}

export type LocationProblem = 'MISSING' | 'INVALID' | 'STALE' | 'INACCURATE' | 'OUTSIDE';

/** Device clocks may run slightly ahead of the server. */
const FUTURE_TOLERANCE_MS = 2 * 60_000;

/**
 * Checks a device position against the office. `at` is the moment of the punch (the capture time
 * for an offline punch). The measured point itself must be inside the radius: the accuracy is
 * limited separately and never widens the fence.
 */
export function checkLocation(
  fix: LocationFix | null,
  policy: GeofencePolicy,
  at: Date,
): { distanceMeters: number | null; problem: LocationProblem | null } {
  if (!fix) return { distanceMeters: null, problem: 'MISSING' };
  const valid =
    Number.isFinite(fix.latitude) &&
    Number.isFinite(fix.longitude) &&
    Math.abs(fix.latitude) <= 90 &&
    Math.abs(fix.longitude) <= 180 &&
    // 0,0 is what broken location providers report.
    !(fix.latitude === 0 && fix.longitude === 0) &&
    fix.accuracyMeters !== null &&
    fix.accuracyMeters >= 0 &&
    fix.measuredAt !== null &&
    !Number.isNaN(fix.measuredAt.getTime());
  if (!valid || fix.measuredAt === null || fix.accuracyMeters === null)
    return { distanceMeters: null, problem: 'INVALID' };
  const distance = Math.round(distanceMeters(fix, policy.office));
  const age = at.getTime() - fix.measuredAt.getTime();
  if (age < -FUTURE_TOLERANCE_MS) return { distanceMeters: distance, problem: 'INVALID' };
  if (age > policy.maxAgeSeconds * 1000) return { distanceMeters: distance, problem: 'STALE' };
  if (fix.accuracyMeters > policy.maxAccuracyMeters)
    return { distanceMeters: distance, problem: 'INACCURATE' };
  return {
    distanceMeters: distance,
    problem: distance > policy.radiusMeters ? 'OUTSIDE' : null,
  };
}
