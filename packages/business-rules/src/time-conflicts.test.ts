import { describe, expect, it } from 'vitest';
import {
  checkLocation,
  coverageOn,
  describePeriod,
  distanceMeters,
  halfDaySlots,
  periodsOverlap,
  type TimePeriod,
} from './time-conflicts.js';

const p = (
  startDate: string,
  endDate = startDate,
  startSession: TimePeriod['startSession'] = 'FULL',
  endSession: TimePeriod['endSession'] = 'FULL',
): TimePeriod => ({ startDate, endDate, startSession, endSession });

describe('half-day periods', () => {
  it('counts two slots per day from 2000-01-01', () => {
    expect(halfDaySlots(p('2000-01-01'))).toEqual({ from: 0, to: 2 });
    expect(halfDaySlots(p('2000-01-01', '2000-01-01', 'SECOND_HALF'))).toEqual({ from: 1, to: 2 });
    expect(halfDaySlots(p('2000-01-02', '2000-01-03', 'SECOND_HALF', 'FIRST_HALF'))).toEqual({
      from: 3,
      to: 5,
    });
  });

  it.each([
    ['exact duplicate', p('2027-01-05', '2027-01-07'), p('2027-01-05', '2027-01-07'), true],
    ['partial overlap', p('2027-01-05', '2027-01-07'), p('2027-01-07', '2027-01-09'), true],
    ['containment', p('2027-01-05', '2027-01-09'), p('2027-01-06'), true],
    ['contained by', p('2027-01-06'), p('2027-01-05', '2027-01-09'), true],
    ['adjacent days', p('2027-01-05', '2027-01-06'), p('2027-01-07'), false],
    [
      'two halves of one day',
      p('2027-01-05', '2027-01-05', 'FIRST_HALF', 'FIRST_HALF'),
      p('2027-01-05', '2027-01-05', 'SECOND_HALF', 'SECOND_HALF'),
      false,
    ],
    [
      'a boundary day shared by half',
      p('2027-01-05', '2027-01-06', 'FULL', 'FIRST_HALF'),
      p('2027-01-06', '2027-01-08', 'SECOND_HALF', 'FULL'),
      false,
    ],
    [
      'a half inside a full day',
      p('2027-01-05'),
      p('2027-01-05', '2027-01-05', 'SECOND_HALF', 'SECOND_HALF'),
      true,
    ],
  ])('%s', (_name, a, b, expected) => {
    expect(periodsOverlap(a, b)).toBe(expected);
    expect(periodsOverlap(b, a)).toBe(expected);
  });

  it('adds up the coverage of a day', () => {
    const am = p('2027-01-05', '2027-01-05', 'FIRST_HALF', 'FIRST_HALF');
    const pm = p('2027-01-05', '2027-01-05', 'SECOND_HALF', 'SECOND_HALF');
    expect(coverageOn('2027-01-05', [])).toBeNull();
    expect(coverageOn('2027-01-05', [am])).toBe('FIRST_HALF');
    expect(coverageOn('2027-01-05', [am, pm])).toBe('FULL');
    expect(coverageOn('2027-01-06', [am, pm])).toBeNull();
    expect(describePeriod(am)).toBe('2027-01-05 (first half)');
    expect(describePeriod(p('2027-01-05', '2027-01-07'))).toBe('2027-01-05 to 2027-01-07');
  });
});

describe('office location', () => {
  const office = { latitude: 12.9716, longitude: 77.5946 };
  const at = new Date('2027-01-05T04:00:00Z');
  const policy = { office, radiusMeters: 200, maxAccuracyMeters: 100, maxAgeSeconds: 120 };
  const fix = (over: object = {}) => ({ ...office, accuracyMeters: 20, measuredAt: at, ...over });
  /** Degrees of latitude for a distance in metres. */
  const north = (m: number) => office.latitude + m / 111_195;

  it('measures distance', () => {
    expect(distanceMeters(office, office)).toBe(0);
    // Bengaluru to Pune is about 735 km.
    const km = distanceMeters(office, { latitude: 18.5204, longitude: 73.8567 }) / 1000;
    expect(km).toBeGreaterThan(725);
    expect(km).toBeLessThan(745);
  });

  it('accepts inside and on the edge, rejects outside', () => {
    expect(checkLocation(fix(), policy, at)).toEqual({ distanceMeters: 0, problem: null });
    expect(checkLocation(fix({ latitude: north(199) }), policy, at).problem).toBeNull();
    expect(checkLocation(fix({ latitude: north(202) }), policy, at)).toEqual({
      distanceMeters: 202,
      problem: 'OUTSIDE',
    });
  });

  it('explains missing, invalid, stale and inaccurate fixes', () => {
    const problem = (over: object) => checkLocation(fix(over), policy, at).problem;
    expect(checkLocation(null, policy, at).problem).toBe('MISSING');
    expect(problem({ latitude: Number.NaN })).toBe('INVALID');
    expect(problem({ latitude: 0, longitude: 0 })).toBe('INVALID');
    expect(problem({ accuracyMeters: null })).toBe('INVALID');
    expect(problem({ measuredAt: null })).toBe('INVALID');
    expect(problem({ measuredAt: new Date(at.getTime() + 10 * 60_000) })).toBe('INVALID');
    expect(problem({ measuredAt: new Date(at.getTime() - 121_000) })).toBe('STALE');
    expect(problem({ measuredAt: new Date(at.getTime() - 119_000) })).toBeNull();
    expect(problem({ accuracyMeters: 101 })).toBe('INACCURATE');
  });
});
