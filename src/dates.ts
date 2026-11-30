import { IdentityError, toDate, type NowInput } from "./util.js";

export interface YMD { y: number; m: number; d: number }

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 0;
}

/** True only for a real calendar date (no 31 Feb, no 29 Feb in a non leap year). */
export function isRealDate(y: number, m: number, d: number): boolean {
  return Number.isInteger(y) && Number.isInteger(m) && Number.isInteger(d) && y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");

export function toIsoDate(p: YMD): string {
  return `${pad(p.y, 4)}-${pad(p.m, 2)}-${pad(p.d, 2)}`;
}

/** Parses a strict `YYYY-MM-DD` that is a real calendar date. Anything else is null. */
export function parseIsoDate(s: string | null | undefined): YMD | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  return isRealDate(y, mo, d) ? { y, m: mo, d } : null;
}

/** Today's calendar date in UTC from the supplied clock value (day boundary is UTC, a documented simplification). */
export function todayParts(now: NowInput): YMD {
  const d = toDate(now);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

export function compareYmd(a: YMD, b: YMD): number {
  return a.y !== b.y ? a.y - b.y : a.m !== b.m ? a.m - b.m : a.d - b.d;
}

/** Completed years between a birth date and `now`. Null when the date of birth is not a real ISO date or is in the future. */
export function ageInYears(dob: string | null | undefined, now: NowInput): number | null {
  const b = parseIsoDate(dob);
  if (!b) return null;
  const t = todayParts(now);
  if (compareYmd(b, t) > 0) return null;
  let age = t.y - b.y;
  if (t.m < b.m || (t.m === b.m && t.d < b.d)) age -= 1;
  return age;
}

/**
 * The calendar date on which a person born on `dob` reaches `years` years.
 * A 29 February birth date reaches the age on 1 March in non leap years (documented convention, not a legal statement).
 */
export function dateAtAge(dob: string, years: number): string {
  const b = parseIsoDate(dob);
  if (!b) throw new IdentityError("DOB_INVALID");
  const y = b.y + years;
  if (b.m === 2 && b.d === 29 && !isLeapYear(y)) return toIsoDate({ y, m: 3, d: 1 });
  return toIsoDate({ y, m: b.m, d: b.d });
}

export function daysBetween(a: YMD, b: YMD): number {
  const ua = Date.UTC(a.y, a.m - 1, a.d);
  const ub = Date.UTC(b.y, b.m - 1, b.d);
  return Math.round((ub - ua) / 86_400_000);
}
