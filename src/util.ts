/**
 * Error carrying a stable machine code. The message is the code itself: never a patient value
 * (rule: no patient data in error messages, logs or exceptions).
 */
export class IdentityError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "IdentityError";
    this.code = code;
  }
}

/** A clock value supplied by the CALLER. No function in this package reads the system clock. */
export type NowInput = Date | string | number;

export function toDate(now: NowInput): Date {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) throw new IdentityError("INVALID_NOW");
  return d;
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function round(n: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
