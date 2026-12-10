import { createHmac } from "node:crypto";
import { arabicSkeletonTokens, hasArabicLetters, latinSkeletonTokens, normalizeArabicName } from "./arabic.js";
import { stripNonDigits, toAsciiDigits } from "./digits.js";
import { normalizeEgyptianMobile } from "./phone.js";
import { IdentityError } from "./util.js";
import type { PatientRecord } from "./matching.js";

/*
 * Blind indexes let a database search an encrypted identifier by equality without storing it in clear:
 * HMAC-SHA256 over the NORMALISED value with a per purpose sub key. The same value under two purposes gives different hashes,
 * so an index for national ids can never be joined to one for phones. The key is supplied by the caller (KMS / secret store);
 * this package never reads the environment. A blind index leaks equality (and frequency): do not use it for low entropy values
 * without understanding that, and rotate the key by re-indexing.
 */

export type BlindIndexPurpose = "nid" | "mobile" | "passport" | "mrn" | "dob" | "namekey" | (string & {});

const MIN_KEY_BYTES = 16;

function normalizeForPurpose(value: string, purpose: string): string {
  const v = String(value ?? "");
  switch (purpose) {
    case "nid": return stripNonDigits(v);
    case "mobile": {
      const r = normalizeEgyptianMobile(v);
      return r.e164 ?? stripNonDigits(v);
    }
    case "passport": return toAsciiDigits(v).toUpperCase().replace(/[^A-Z0-9]+/g, "");
    case "mrn": return v.trim();
    case "dob": return toAsciiDigits(v).trim();
    case "namekey": return v.trim().toLowerCase();
    default: return toAsciiDigits(v).trim().toLowerCase();
  }
}

/** Hex HMAC-SHA256 of the normalised value. Returns null when the normalised value is empty. Throws IdentityError KEY_TOO_SHORT for keys under 16 bytes. */
export function blindIndex(value: string, key: string | Buffer, purpose: BlindIndexPurpose): string | null {
  const keyBuf = typeof key === "string" ? Buffer.from(key, "utf8") : key;
  if (keyBuf.length < MIN_KEY_BYTES) throw new IdentityError("KEY_TOO_SHORT");
  if (!purpose) throw new IdentityError("PURPOSE_REQUIRED");
  const normalized = normalizeForPurpose(value, purpose);
  if (!normalized) return null;
  const sub = createHmac("sha256", keyBuf).update(`kx-blind-index:v1:${purpose}`).digest();
  return createHmac("sha256", sub).update(normalized).digest("hex");
}

/** Shows only the last 4 digits: 29001011234567 -> **********4567. Fewer than 5 digits are fully masked. null for empty input. */
export function maskNationalId(value: string | null | undefined): string | null {
  const d = stripNonDigits(value ?? "");
  if (!d) return null;
  if (d.length <= 4) return "*".repeat(d.length);
  return "*".repeat(d.length - 4) + d.slice(-4);
}

/** Keeps the +country prefix and the last 4 digits: +201012345678 -> +20******5678. Anything that is not E.164 shape is masked except the last 4 digits. */
export function maskPhone(value: string | null | undefined): string | null {
  const t = toAsciiDigits(value ?? "").trim();
  const d = t.replace(/\D+/g, "");
  if (!d) return null;
  if (d.length <= 4) return "*".repeat(d.length);
  const prefix = t.startsWith("+") && d.startsWith("20") ? "+20" : t.startsWith("+") ? "+" : "";
  const keep = prefix === "+20" ? 2 : 0;
  return prefix + "*".repeat(d.length - 4 - keep) + d.slice(-4);
}

/** Keeps the first letter of each name token: Ahmed Mohamed Ali -> A**** M****** A**. null for empty input. */
export function maskName(value: string | null | undefined): string | null {
  const tokens = (value ?? "").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  return tokens.map((t) => { const chars = [...t]; return chars[0]! + "*".repeat(Math.max(chars.length - 1, 1)); }).join(" ");
}

/**
 * Blocking keys for candidate retrieval over blind indexes (nid, passport, mobile, external ids, mrn and
 * name skeleton + birth year, family skeleton + full birth date). A record is a candidate for a query when they share at least one key. The first name key is
 * `first skeleton | last skeleton | birth year`: robust to vowel spelling variants, NOT to consonant typos. `last skeleton | birth date` still retrieves the
 * record when the given name was mistyped; matching then decides, and sends such a case to review only.
 */
export function blockingKeys(r: PatientRecord, key: string | Buffer): string[] {
  const keys: string[] = [];
  const push = (v: string | null) => { if (v) keys.push(v); };
  if (r.nationalId && r.nationalIdCountry) push(blindIndex(`${r.nationalIdCountry.toUpperCase()}:${stripNonDigits(r.nationalId)}`, key, "nid"));
  if (r.passportNo && r.passportCountry) push(blindIndex(`${r.passportCountry.toUpperCase()}:${r.passportNo}`, key, "passport"));
  if (r.mobileE164) push(blindIndex(r.mobileE164, key, "mobile"));
  for (const e of r.externalIds ?? []) if (e.system && e.value) push(blindIndex(`${e.system}|${e.value}`, key, "extid"));
  const year = /^(\d{4})/.exec(r.dob ?? "")?.[1];
  if (year) {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(r.dob ?? "")?.[0];
    for (const name of [r.nameAr, r.nameEn]) {
      if (!name) continue;
      const sk = hasArabicLetters(name) ? arabicSkeletonTokens(normalizeArabicName(name, { stripPrefixes: true })) : latinSkeletonTokens(name);
      if (sk.length >= 2 && day) push(blindIndex(`${sk[sk.length - 1]}|${day}`, key, "namekey"));
      if (sk.length >= 2) push(blindIndex(`${sk[0]}|${sk[sk.length - 1]}|${year}`, key, "namekey"));
      else if (sk.length === 1) push(blindIndex(`${sk[0]}|${year}`, key, "namekey"));
    }
  }
  return [...new Set(keys)];
}
