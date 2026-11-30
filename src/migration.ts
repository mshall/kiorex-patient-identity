import { createHash } from "node:crypto";
import { hasArabicLetters, normalizeArabicName, normalizeLatinName } from "./arabic.js";
import { blockingKeys } from "./blind-index.js";
import { compareYmd, isRealDate, todayParts, toIsoDate } from "./dates.js";
import { toAsciiDigits, stripNonDigits } from "./digits.js";
import type { CountryIdentityAdapter } from "./countries.js";
import { DEFAULT_MATCH_POLICY, rankCandidates, type MatchPolicy, type PatientRecord } from "./matching.js";
import type { NowInput } from "./util.js";

/*
 * Import planning for migrating patients from another system. Everything is a DRY RUN classification: this module never writes.
 * A row can only ever be CREATE, skipped, sent to review, flagged as CONFLICT or INVALID. It is never an update of clinical data.
 */

export type CanonicalField = "name" | "nameAr" | "nameEn" | "mobile" | "nationalId" | "passportNo" | "dob" | "sex" | "mrn" | "approxAge";

interface Synonym { field: CanonicalField; terms: string[] }

const SYNONYMS: Synonym[] = [
  { field: "nameAr", terms: ["الاسم بالعربي", "الاسم بالعربية", "الاسم عربي", "name arabic", "arabic name", "name ar", "name (arabic)", "اسم المريض بالعربي"] },
  { field: "nameEn", terms: ["الاسم بالانجليزي", "الاسم بالانجليزية", "الاسم انجليزي", "name english", "english name", "name en", "name (english)", "full name en"] },
  { field: "name", terms: ["الاسم", "اسم المريض", "اسم", "الاسم بالكامل", "الاسم الكامل", "المريض", "name", "patient name", "full name", "fullname", "patient", "patient full name"] },
  { field: "mobile", terms: ["الموبايل", "موبايل", "رقم الموبايل", "المحمول", "رقم المحمول", "رقم التليفون", "التليفون", "تليفون", "رقم الهاتف", "الهاتف", "هاتف", "رقم الجوال", "جوال", "mobile", "mobile no", "mobile number", "phone", "phone no", "phone number", "cell", "tel", "telephone", "contact number", "contact no"] },
  { field: "nationalId", terms: ["الرقم القومي", "رقم قومي", "رقم البطاقة", "الرقم القومى", "national id", "national no", "nid", "national number", "id number", "id no", "ssn", "national identification number"] },
  { field: "passportNo", terms: ["رقم جواز السفر", "جواز السفر", "رقم الجواز", "passport", "passport no", "passport number"] },
  { field: "dob", terms: ["تاريخ الميلاد", "تاريخ ميلاد", "الميلاد", "تاريخ الولادة", "dob", "date of birth", "birth date", "birthdate", "birthday", "d.o.b"] },
  { field: "sex", terms: ["النوع", "الجنس", "gender", "sex"] },
  { field: "mrn", terms: ["رقم الملف", "رقم ملف", "الملف", "رقم المريض", "كود المريض", "mrn", "file no", "file number", "file", "patient id", "patient no", "medical record number", "medical record no", "record no", "chart no"] },
  { field: "approxAge", terms: ["العمر", "السن", "age", "age years", "age (years)"] },
];

function normHeader(h: string): string {
  const s = toAsciiDigits(h).normalize("NFKC").toLowerCase();
  return hasArabicLetters(s)
    ? normalizeArabicName(s.replace(/[()_\-:./]+/g, " ")).replace(/\s+/g, " ")
    : s.replace(/[()_\-:./#]+/g, " ").replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
}

const TERM_INDEX: Array<{ field: CanonicalField; norm: string }> = SYNONYMS.flatMap((s) => s.terms.map((t) => ({ field: s.field, norm: normHeader(t) })));

export interface ColumnSuggestion {
  header: string;
  field: CanonicalField | null;
  /** 0..1. Exact synonym 0.95, a header that contains a synonym 0.7, otherwise null field with 0. */
  confidence: number;
  /** MATCH_EXACT | MATCH_CONTAINS | NO_MATCH | DUPLICATE_FIELD */
  reason: string;
}

/** Suggests which canonical field each header holds, from Arabic and English synonyms. When two headers map to one field the stronger keeps it. The user confirms the mapping. */
export function suggestColumnMapping(headers: string[]): ColumnSuggestion[] {
  const raw: ColumnSuggestion[] = headers.map((header) => {
    const n = normHeader(header);
    if (!n) return { header, field: null, confidence: 0, reason: "NO_MATCH" };
    const exact = TERM_INDEX.find((t) => t.norm === n);
    if (exact) return { header, field: exact.field, confidence: 0.95, reason: "MATCH_EXACT" };
    // header contains a synonym as a whole word sequence; prefer the longest synonym
    const padded = ` ${n} `;
    let best: { field: CanonicalField; len: number } | null = null;
    for (const t of TERM_INDEX) {
      if (t.norm.length >= 3 && padded.includes(` ${t.norm} `) && (!best || t.norm.length > best.len)) best = { field: t.field, len: t.norm.length };
    }
    return best ? { header, field: best.field, confidence: 0.7, reason: "MATCH_CONTAINS" } : { header, field: null, confidence: 0, reason: "NO_MATCH" };
  });
  const winner = new Map<CanonicalField, number>();
  raw.forEach((s, i) => {
    if (!s.field) return;
    const w = winner.get(s.field);
    if (w === undefined || s.confidence > raw[w]!.confidence) winner.set(s.field, i);
  });
  return raw.map((s, i) => (s.field && winner.get(s.field) !== i ? { header: s.header, field: null, confidence: 0, reason: "DUPLICATE_FIELD" } : s));
}

export type ColumnMapping = Partial<Record<CanonicalField, string>>;

/** Builds a field -> header mapping from suggestions at or above a confidence floor. */
export function mappingFromSuggestions(suggestions: ColumnSuggestion[], minConfidence = 0.7): ColumnMapping {
  const m: ColumnMapping = {};
  for (const s of suggestions) if (s.field && s.confidence >= minConfidence) m[s.field] = s.header;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------------

export interface ImportRowResult {
  record: PatientRecord;
  /** Fatal codes: the row is INVALID. */
  errors: string[];
  /** Non fatal notes, e.g. DOB_DAY_FIRST_ASSUMED. */
  warnings: string[];
}

export interface ValidateContext { now?: NowInput; country?: string }

const SEX_MAP: Record<string, "male" | "female"> = {
  m: "male", male: "male", man: "male", boy: "male", ذكر: "male", ولد: "male", رجل: "male",
  f: "female", female: "female", woman: "female", girl: "female", انثي: "female", انثى: "female", أنثى: "female", بنت: "female", سيده: "female", سيدة: "female",
};

function parseDob(raw: string, now?: NowInput): { dob: string | null; error?: string; warning?: string } {
  const s = toAsciiDigits(raw).trim();
  if (!s) return { dob: null };
  let y: number, m: number, d: number;
  let warning: string | undefined;
  let mm = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (mm) { y = +mm[1]!; m = +mm[2]!; d = +mm[3]!; }
  else if ((mm = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) {
    y = +mm[3]!; d = +mm[1]!; m = +mm[2]!; // day first (Egypt convention)
    if (d <= 12 && m <= 12 && d !== m) warning = "DOB_DAY_FIRST_ASSUMED";
  } else return { dob: null, error: "DOB_UNPARSEABLE" };
  if (!isRealDate(y, m, d)) return { dob: null, error: "DOB_INVALID" };
  const iso = toIsoDate({ y, m, d });
  if (now !== undefined && compareYmd({ y, m, d }, todayParts(now)) > 0) return { dob: null, error: "DOB_IN_FUTURE" };
  return warning ? { dob: iso, warning } : { dob: iso };
}

/**
 * Normalises one raw row (header -> text) using the confirmed mapping and a country adapter.
 * Invalid values are NOT repaired and are left off the record: the row gets an error code instead.
 * Sex is never guessed from a name. An approximate age is kept as approxAgeYears and never becomes a date of birth.
 */
export function validateImportRow(row: Record<string, string>, mapping: ColumnMapping, adapter: CountryIdentityAdapter, ctx: ValidateContext = {}): ImportRowResult {
  const errors: string[] = [], warnings: string[] = [];
  const rec: PatientRecord = {};
  const get = (f: CanonicalField): string => {
    const h = mapping[f];
    const v = h === undefined ? undefined : row[h];
    return typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim();
  };
  const setName = (raw: string, forced?: "ar" | "en") => {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) return;
    if (forced === "ar" || (!forced && hasArabicLetters(t))) rec.nameAr = t; else rec.nameEn = t;
  };
  setName(get("name")); setName(get("nameAr"), "ar"); setName(get("nameEn"), "en");
  if (!rec.nameAr && !rec.nameEn) errors.push("NAME_MISSING");

  const mobile = get("mobile");
  if (mobile) {
    const r = adapter.normalizeMobile(mobile);
    if (r.valid && r.e164) rec.mobileE164 = r.e164; else errors.push("MOBILE_INVALID");
  }
  const nid = get("nationalId");
  let nidDob: string | null = null;
  if (nid) {
    const docType = adapter.documentTypes.find((t) => t.code === "NATIONAL_ID")?.code ?? adapter.documentTypes[0]?.code ?? "NATIONAL_ID";
    const v = adapter.validateDocument(docType, nid, { now: ctx.now });
    if (v.valid && v.normalized) {
      rec.nationalId = v.normalized; rec.nationalIdCountry = adapter.country;
      nidDob = adapter.decodeNationalId?.(nid, { now: ctx.now }).birthDate ?? null;
    } else errors.push("NID_INVALID");
  }
  const passport = get("passportNo");
  if (passport) {
    const v = adapter.validateDocument("PASSPORT", passport);
    if (v.valid && v.normalized) { rec.passportNo = v.normalized; rec.passportCountry = adapter.country; } else errors.push("PASSPORT_INVALID");
  }
  const dobRaw = get("dob");
  if (dobRaw) {
    const p = parseDob(dobRaw, ctx.now);
    if (p.error) errors.push(p.error);
    else if (p.dob) {
      rec.dob = p.dob;
      if (p.warning) warnings.push(p.warning);
      if (nidDob && nidDob !== p.dob) errors.push("DOB_NID_MISMATCH");
    }
  }
  const sexRaw = get("sex");
  if (sexRaw) {
    const s = SEX_MAP[normalizeArabicName(sexRaw) || sexRaw.trim().toLowerCase()] ?? SEX_MAP[sexRaw.trim().toLowerCase()];
    if (s) rec.sex = s; else errors.push("SEX_UNRECOGNISED");
  }
  const mrn = get("mrn");
  if (mrn) rec.mrn = mrn;
  const age = get("approxAge");
  if (age) {
    const n = Number(stripNonDigits(age));
    if (/^\d{1,3}$/.test(stripNonDigits(age)) && n <= 120) rec.approxAgeYears = n; else errors.push("AGE_INVALID");
  }
  return { record: rec, errors, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------------

function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) o[k] = canon(x);
    }
    return o;
  }
  return v;
}

/** Normalises the identity-bearing parts of a record (names folded) so cosmetic differences do not change the row key. */
function rowKeyBasis(r: PatientRecord): unknown {
  return canon({
    ...r,
    id: undefined,
    nameAr: r.nameAr ? normalizeArabicName(r.nameAr) : undefined,
    nameEn: r.nameEn ? normalizeLatinName(r.nameEn) : undefined,
    previousNames: undefined,
  });
}

/** Deterministic idempotency key of a normalised row: `kxrow1:` + sha256 hex of its canonical JSON. The same row always gets the same key, so retries are safe. */
export function rowIdempotencyKey(r: PatientRecord): string {
  return "kxrow1:" + createHash("sha256").update(JSON.stringify(rowKeyBasis(r))).digest("hex");
}

export type ImportAction = "CREATE" | "SKIP_DUPLICATE_IN_FILE" | "SKIP_ALREADY_EXISTS" | "POSSIBLE_MATCH_REVIEW" | "CONFLICT" | "INVALID";

export interface ImportRowInput { rowNumber: number; record: PatientRecord; errors?: string[] }

export interface ImportPlanRow {
  rowNumber: number;
  action: ImportAction;
  idempotencyKey: string;
  /** Existing or earlier-row candidate id this decision refers to. */
  matchedId?: string;
  codes: string[];
}

export interface ImportPlan {
  rows: ImportPlanRow[];
  summary: Record<ImportAction, number>;
}

/** The caller's lookup of EXISTING patients that could match a row (it should query by blind index keys). Return an empty list for none. */
export type ExistingIndex = (record: PatientRecord) => PatientRecord[];

/** In-memory existing index over a record list, blocked on national id, mobile, name skeleton + year. For tests and small imports. */
export function buildExistingIndex(records: PatientRecord[], blockingKey = "kx-plan-blocking-key"): ExistingIndex {
  const map = new Map<string, PatientRecord[]>();
  for (const r of records) for (const k of blockingKeys(r, blockingKey)) { const l = map.get(k); if (l) l.push(r); else map.set(k, [r]); }
  return (q) => {
    const seen = new Set<PatientRecord>();
    for (const k of blockingKeys(q, blockingKey)) for (const r of map.get(k) ?? []) seen.add(r);
    return [...seen];
  };
}

const PLAN_KEY = "kx-plan-blocking-key";

/**
 * Dry run: classifies each row against the file itself and against the existing patients. Rows are processed in order and
 * the first occurrence wins. Possible matches go to human review; nothing is ever merged or updated here, and there is no
 * action that overwrites clinical data.
 */
export function planImport(rows: ImportRowInput[], existing: ExistingIndex, policy: MatchPolicy = DEFAULT_MATCH_POLICY, opts: { now?: NowInput } = {}): ImportPlan {
  const out: ImportPlanRow[] = [];
  const seenKeys = new Map<string, number>();
  const fileIndex = new Map<string, PatientRecord[]>();
  const fileIds = new Map<PatientRecord, string>();
  for (const row of rows) {
    const idempotencyKey = rowIdempotencyKey(row.record);
    const push = (action: ImportAction, codes: string[], matchedId?: string) => out.push(matchedId ? { rowNumber: row.rowNumber, action, idempotencyKey, matchedId, codes } : { rowNumber: row.rowNumber, action, idempotencyKey, codes });
    if (row.errors && row.errors.length > 0) { push("INVALID", [...row.errors]); continue; }
    if (seenKeys.has(idempotencyKey)) { push("SKIP_DUPLICATE_IN_FILE", ["IDENTICAL_ROW"], `row:${seenKeys.get(idempotencyKey)}`); continue; }

    const rec = row.record;
    const fileCandidates = new Set<PatientRecord>();
    for (const k of blockingKeys(rec, PLAN_KEY)) for (const c of fileIndex.get(k) ?? []) fileCandidates.add(c);
    const existingRank = rankCandidates(rec, existing(rec), policy, opts)[0];

    const register = () => {
      seenKeys.set(idempotencyKey, row.rowNumber);
      fileIds.set(rec, `row:${row.rowNumber}`);
      for (const k of blockingKeys(rec, PLAN_KEY)) { const l = fileIndex.get(k); if (l) l.push(rec); else fileIndex.set(k, [rec]); }
    };

    // earlier rows are ranked with their row id as candidate id
    const fileRanked = rankCandidates(rec, [...fileCandidates].map((c) => ({ ...c, id: fileIds.get(c)! })), policy, opts)[0];

    if (fileRanked?.outcome === "VERIFIED_EXISTING") { push("SKIP_DUPLICATE_IN_FILE", ["SAME_PERSON_EARLIER_ROW"], fileRanked.candidateId); continue; }
    if (fileRanked?.outcome === "CONFLICT") { push("CONFLICT", ["CONFLICTS_WITH_EARLIER_ROW"], fileRanked.candidateId); register(); continue; }
    if (existingRank?.outcome === "VERIFIED_EXISTING") { push("SKIP_ALREADY_EXISTS", ["VERIFIED_EXISTING"], existingRank.candidateId); register(); continue; }
    if (existingRank?.outcome === "CONFLICT") { push("CONFLICT", ["CONFLICTS_WITH_EXISTING"], existingRank.candidateId); register(); continue; }
    if (existingRank?.outcome === "POSSIBLE_MATCH") { push("POSSIBLE_MATCH_REVIEW", ["POSSIBLE_EXISTING"], existingRank.candidateId); register(); continue; }
    if (fileRanked?.outcome === "POSSIBLE_MATCH") { push("POSSIBLE_MATCH_REVIEW", ["POSSIBLE_EARLIER_ROW"], fileRanked.candidateId); register(); continue; }
    push("CREATE", []);
    register();
  }
  const summary: Record<ImportAction, number> = { CREATE: 0, SKIP_DUPLICATE_IN_FILE: 0, SKIP_ALREADY_EXISTS: 0, POSSIBLE_MATCH_REVIEW: 0, CONFLICT: 0, INVALID: 0 };
  for (const r of out) summary[r.action]++;
  return { rows: out, summary };
}

