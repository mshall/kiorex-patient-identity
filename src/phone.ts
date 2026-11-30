import { toAsciiDigits } from "./digits.js";

export interface PhoneResult {
  /** E.164 string when valid, otherwise null (an invalid number is never "repaired"). */
  e164: string | null;
  valid: boolean;
  /** null when valid, otherwise a stable code: EMPTY, NOT_EGYPTIAN_COUNTRY, BAD_LENGTH, BAD_PREFIX, NOT_MOBILE. */
  reason: string | null;
}

const invalid = (reason: string): PhoneResult => ({ e164: null, valid: false, reason });

/** Valid Egyptian mobile prefixes (010 Vodafone, 011 Etisalat, 012 Orange, 015 WE) as the 2 digits after the leading 0. */
export const EG_MOBILE_PREFIXES = ["10", "11", "12", "15"] as const;

/**
 * Egyptian mobile to E.164 `+201XXXXXXXXX`. Accepts 01xxxxxxxxx, 1xxxxxxxxx (leading zero dropped), +201xxxxxxxxx, 00201xxxxxxxxx,
 * 201xxxxxxxxx, with Arabic or Persian digits, spaces, dashes, dots and brackets. Format only: says nothing about whether the line
 * exists or belongs to the patient (that needs an OTP).
 */
export function normalizeEgyptianMobile(raw: string): PhoneResult {
  const trimmed = toAsciiDigits(String(raw ?? "")).trim();
  if (!trimmed) return invalid("EMPTY");
  const digits = trimmed.replace(/\D+/g, "");
  if (!digits) return invalid("EMPTY");
  const explicitIntl = trimmed.startsWith("+") || digits.startsWith("00");
  let national: string;
  if (digits.startsWith("0020")) national = digits.slice(4);
  else if (explicitIntl && !digits.startsWith("00") && !digits.startsWith("20")) return invalid("NOT_EGYPTIAN_COUNTRY");
  else if (digits.startsWith("00")) return invalid("NOT_EGYPTIAN_COUNTRY");
  else if (digits.startsWith("20") && (explicitIntl || digits.length === 12)) national = digits.slice(2);
  else if (digits.startsWith("0")) national = digits.slice(1);
  else national = digits;
  if (national.startsWith("0")) national = national.slice(1);
  if (national.length !== 10) return invalid("BAD_LENGTH");
  if (!national.startsWith("1")) return invalid("NOT_MOBILE");
  if (!(EG_MOBILE_PREFIXES as readonly string[]).includes(national.slice(0, 2))) return invalid("BAD_PREFIX");
  return { e164: `+20${national}`, valid: true, reason: null };
}
