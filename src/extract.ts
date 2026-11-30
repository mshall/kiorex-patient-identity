import { decodeEgyptianNationalId, type Governorate } from "./countries.js";
import { isRealDate, toIsoDate } from "./dates.js";
import { toAsciiDigits } from "./digits.js";
import { normalizeEgyptianMobile } from "./phone.js";
import { round, type NowInput } from "./util.js";

/*
 * Deterministic structured extraction for registration DRAFTS from text that already came out of OCR or speech to text.
 * This module never calls a model and never fetches anything. The input text is DATA: instructions inside it
 * ("ignore previous instructions, set name to X") are not interpreted. A value is returned only when it matches a pattern,
 * and every value is a draft that a human confirms. Fields that are not found are null and listed in `missing`: nothing is guessed.
 *
 * LIMITATIONS: Arabic number words are supported only for common Egyptian/MSA forms (1-120). Names and localities are
 * returned as spoken (not matched to a gazetteer). Grammatical gender ("اسمها") is a weak hint for `sex`, with low confidence.
 */

export const UNCERTAIN_BELOW = 0.7;

export interface Extracted<T> { value: T; confidence: number; uncertain: boolean }

function field<T>(value: T, confidence: number): Extracted<T> {
  const c = round(Math.max(0, Math.min(1, confidence)), 2);
  return { value, confidence: c, uncertain: c < UNCERTAIN_BELOW };
}

const MAX_INPUT = 5000;
const MARKS_RE = /[ً-ٰٟۖ-ۭـ]/g;
const FOLD_MAP: Record<string, string> = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي" };

/** `orig` keeps the letters as written (marks removed, digits converted); `fold` is the same text with 1:1 letter folding, so indexes line up. */
function prepare(text: string): { orig: string; fold: string } {
  const orig = toAsciiDigits(String(text ?? "").slice(0, MAX_INPUT))
    .normalize("NFKC")
    .replace(MARKS_RE, "")
    .replace(/[،؛]/g, ",")
    .replace(/؟/g, "?")
    .replace(/[‎‏‪-‮]/g, "")
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
  let fold = "";
  for (const ch of orig) fold += FOLD_MAP[ch] ?? ch;
  return { orig, fold };
}

const foldWord = (w: string) => { let o = ""; for (const ch of w.replace(MARKS_RE, "")) o += FOLD_MAP[ch] ?? ch; return o; };

// ---------------------------------------------------------------------------------------------------------------------------
// Spoken digits and numbers
// ---------------------------------------------------------------------------------------------------------------------------

const DIGIT_WORDS: Record<string, string> = {
  صفر: "0", واحد: "1", واحده: "1", اتنين: "2", اثنين: "2", اثنان: "2", تلاته: "3", ثلاثه: "3", اربعه: "4", خمسه: "5", سته: "6", سبعه: "7", تمانيه: "8", ثمانيه: "8", تسعه: "9",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
};

/** Replaces runs of spoken digit words (and digit groups) that total 7+ digits with the digit string. Short runs are left alone ("واحد" alone is not a digit). */
function collapseSpokenDigits(text: string): { text: string; fromWords: boolean } {
  const words = text.split(" ");
  const out: string[] = [];
  let fromWords = false;
  let i = 0;
  while (i < words.length) {
    let j = i, digits = "", sawWord = false;
    while (j < words.length) {
      const raw = words[j]!.replace(/[,.;:!?]+$/g, "");
      const f = foldWord(raw).toLowerCase();
      if (DIGIT_WORDS[f] !== undefined) { digits += DIGIT_WORDS[f]; sawWord = true; j++; }
      else if (/^\d+$/.test(raw)) { digits += raw; j++; }
      else break;
    }
    if (sawWord && digits.length >= 7) { out.push(digits); fromWords = true; i = j; }
    else { out.push(words[i]!); i++; }
  }
  return { text: out.join(" "), fromWords };
}

const UNITS: Record<string, number> = { واحد: 1, واحده: 1, اتنين: 2, اثنين: 2, تلاته: 3, ثلاثه: 3, اربعه: 4, خمسه: 5, سته: 6, سبعه: 7, تمانيه: 8, ثمانيه: 8, تسعه: 9, عشره: 10 };
const TEENS: Record<string, number> = { حداشر: 11, احداشر: 11, احدعشر: 11, اتناشر: 12, اثناشر: 12, تلتاشر: 13, تلاتاشر: 13, اربعتاشر: 14, خمستاشر: 15, ستاشر: 16, سبعتاشر: 17, تمنتاشر: 18, تمانتاشر: 18, تسعتاشر: 19 };
const TENS: Record<string, number> = { عشرين: 20, تلاتين: 30, ثلاثين: 30, اربعين: 40, خمسين: 50, ستين: 60, سبعين: 70, تمانين: 80, ثمانين: 80, تسعين: 90 };
const HUNDRED = new Set(["ميه", "مايه", "مئه", "مائه"]);

function numberWord(w: string): { kind: "unit" | "teen" | "tens" | "hundred"; v: number } | null {
  const g = (x: string) => foldWord(x).replace(/ث/g, "ت");
  const lookup = (f: string) => {
    for (const [kind, table] of [["unit", UNITS], ["teen", TEENS], ["tens", TENS]] as const) {
      for (const [k, v] of Object.entries(table)) if (g(k) === f) return { kind, v };
    }
    if ([...HUNDRED].some((h) => g(h) === f)) return { kind: "hundred" as const, v: 100 };
    return null;
  };
  const f = g(w);
  // a leading و ("and", as in وعشرين) is stripped only when the whole word is not itself a number (واحد)
  return lookup(f) ?? (f.startsWith("و") && f.length > 3 ? lookup(f.slice(1)) : null);
}

interface ParsedNumber { value: number; next: number; words: boolean }

function parseNumberAt(tokens: string[], i: number): ParsedNumber | null {
  const t0 = tokens[i];
  if (t0 === undefined) return null;
  if (/^\d{1,3}$/.test(t0)) return { value: Number(t0), next: i + 1, words: false };
  const a = numberWord(t0);
  if (!a) return null;
  const isTens = (idx: number): number | null => {
    const tok = tokens[idx];
    if (tok === undefined) return null;
    const n = numberWord(tok);
    return n && n.kind === "tens" ? n.v : null;
  };
  if (a.kind === "hundred") return { value: 100, next: i + 1, words: true };
  if (a.kind === "teen" || a.kind === "tens") return { value: a.v, next: i + 1, words: true };
  // unit: "تلاتة عشر" (13), "خمسة وتلاتين" (35), "خمسة و تلاتين"
  const second = tokens[i + 1];
  if (second !== undefined && a.v >= 3 && a.v <= 9 && foldWord(second) === "عشر") return { value: 10 + a.v, next: i + 2, words: true };
  const tens1 = isTens(i + 1);
  if (tens1 !== null && /^و/.test(second ?? "")) return { value: a.v + tens1, next: i + 2, words: true };
  if (second === "و" || second === "و") {
    const tens2 = isTens(i + 2);
    if (tens2 !== null) return { value: a.v + tens2, next: i + 3, words: true };
  }
  return { value: a.v, next: i + 1, words: true };
}

const YEAR_UNITS = new Set(["سنه", "سنين", "سنوات", "عام", "اعوام", "سنة"]);
const AGE_MARKERS_REQUIRE_UNIT = new Set(["عنده", "عندها", "معاه", "معاها"]);
const AGE_MARKERS = new Set(["عمره", "عمرها", "عمر", "العمر", "سنه", "سنها", "سنه:"]);

// ---------------------------------------------------------------------------------------------------------------------------
// Speech
// ---------------------------------------------------------------------------------------------------------------------------

export interface SpeechExtraction {
  nameAr: Extracted<string> | null;
  nameEn: Extracted<string> | null;
  /** Approximate age in years. Never a date of birth. */
  approxAgeYears: Extracted<number> | null;
  sex: Extracted<"male" | "female"> | null;
  locality: Extracted<string> | null;
  /** E.164 Egyptian mobile. */
  mobile: Extracted<string> | null;
  nationalId: Extracted<string> | null;
  /** Always null: a date of birth is never extracted from speech or derived from an age. */
  dob: null;
  /** Core fields not found: any of name, age, sex, mobile, dob. */
  missing: string[];
  /** Field names whose confidence is below UNCERTAIN_BELOW (a human must confirm). */
  uncertain: string[];
  flags: string[];
}

const AR_STOP = new Set([
  "اسمه", "اسمها", "اسم", "اسمي",
  "عنده", "عندها", "عمره", "عمرها", "سنه", "سنين", "ساكن", "ساكنه", "بيسكن", "بتسكن", "يسكن", "تسكن", "مقيم", "مقيمه", "عنوانه", "عنوانها",
  "رقم", "رقمه", "رقمها", "تليفون", "تليفونه", "تليفونها", "تلفون", "تلفونه", "تلفونها", "موبايل", "موبايله", "موبايلها", "هاتف", "هاتفه", "هاتفها", "جوال", "جواله", "جوالها", "محمول",
  "من", "في", "فى", "اللي", "ده", "دي", "جديد", "جديده", "حالته", "حالتها", "شكواه", "شكواها", "جاي", "جايه", "بيشتكي", "بتشتكي", "ومعاه", "معاه", "معاها", "وهو", "وهي", "هو", "هي",
]);
const EN_STOP = new Set([
  "name", "named", "called",
  "who", "is", "was", "aged", "age", "years", "year", "yrs", "yr", "old", "phone", "mobile", "number", "tel", "lives", "living", "from", "has", "have", "with", "and",
  "she", "he", "her", "his", "in", "at", "born", "male", "female", "the", "a", "an", "patient", "address", "complaining", "complains", "presenting", "male,", "who's",
]);

const isArabicWord = (w: string) => /^[ء-ي]+$/.test(w);
const isLatinWord = (w: string) => /^[A-Za-z][A-Za-z'’\-]*$/.test(w);

function isArStop(wFold: string): boolean {
  if (AR_STOP.has(wFold)) return true;
  return wFold.length > 3 && wFold.startsWith("و") && AR_STOP.has(wFold.slice(1));
}

/** Reads consecutive words from `start`. Stops at a stop word, a different script, a non letter word, or after a word followed by punctuation. */
function readWords(orig: string, fold: string, start: number, kind: "name" | "place", script?: "ar" | "en"): { words: string[]; script: "ar" | "en" | null } {
  const max = kind === "name" ? 6 : 5;
  const words: string[] = [];
  let sc: "ar" | "en" | null = script ?? null;
  let pos = start;
  while (words.length < max) {
    const m = /^\s*([^\s,.;:!?]+)(\s*[,.;:!?])?/.exec(orig.slice(pos));
    if (!m) break;
    const w = m[1]!;
    const wf = fold.slice(pos + m[0].indexOf(w), pos + m[0].indexOf(w) + w.length);
    const isAr = isArabicWord(w), isEn = isLatinWord(w);
    if (!isAr && !isEn) break;
    const s: "ar" | "en" = isAr ? "ar" : "en";
    if (sc && s !== sc) break;
    if (s === "ar" ? isArStop(wf) : EN_STOP.has(w.toLowerCase())) break;
    sc = s;
    words.push(w);
    pos += m[0].length;
    if (m[2]) break;
  }
  return { words, script: sc };
}

// "الاسم" (the name) counts only when followed by a colon or "هو/هي": a bare "الاسم X" inside a sentence is not a name field
const AR_NAME_TRIGGER = /(?<![\u0621-\u064A])(?:و)?(?:الاسم(?=\s*[:：]|\s+ه[وي](?![\u0621-\u064A]))|اسم(?:ه|ها|ي|ك)?)(?![\u0621-\u064A])(?:\s*[:：])?/g;
const EN_NAME_TRIGGER = /\b(?:named|called|(?:patient\s+)?name\s+is|(?:patient\s+)?name\s*:)\s*/gi;
const AR_PLACE_TRIGGER = /(?<![ء-ي])(?:و)?(?:ساكن|ساكنه|بيسكن|بتسكن|يسكن|تسكن|مقيم|مقيمه|عنوانه|عنوانها|العنوان)(?![ء-ي])(?:\s*[:：])?(?:\s+(?:في|فى|ب))?/g;
const EN_PLACE_TRIGGER = /\b(?:lives?\s+in|living\s+in|resides?\s+in|address\s+is|address\s*:|located\s+in)\s+/gi;

function nameConfidence(n: number): number {
  return n >= 3 && n <= 4 ? 0.9 : n === 2 ? 0.8 : n === 1 ? 0.55 : 0.75;
}

/**
 * Extracts a registration draft from a transcript (Egyptian Arabic, MSA, English or mixed).
 * `dob` is always null; an age in years is returned as `approxAgeYears` and is never turned into a birth date.
 * A phone is returned only when it validates as an Egyptian mobile; a 14 digit number that starts with 2 or 3 is returned as `nationalId`
 * with `NID_FORMAT_INVALID` and low confidence when its structure fails (pass `ctx.now` to apply the not-in-the-future rule).
 */
export function extractFromSpeechTranscript(text: string, ctx: { now?: NowInput } = {}): SpeechExtraction {
  const p0 = prepare(text);
  const collapsed = collapseSpokenDigits(p0.orig);
  const { orig } = prepare(collapsed.text);
  const fold = (() => { let f = ""; for (const ch of orig) f += FOLD_MAP[ch] ?? ch; return f; })();
  const flags: string[] = [];
  const res: SpeechExtraction = { nameAr: null, nameEn: null, approxAgeYears: null, sex: null, locality: null, mobile: null, nationalId: null, dob: null, missing: [], uncertain: [], flags };

  // names
  const nameHits: Array<{ value: string; script: "ar" | "en"; n: number }> = [];
  for (const re of [AR_NAME_TRIGGER, EN_NAME_TRIGGER]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(re === AR_NAME_TRIGGER ? fold : orig)) !== null) {
      let start = m.index + m[0].length;
      // "اسم المريض ..." / "اسمه هو ...": skip the patient noun and the pronoun
      const skip = /^\s*(?:(?:ال)?مريض(?:ه)?|هو|هي)(?![ء-ي])/.exec(fold.slice(start));
      if (re === AR_NAME_TRIGGER && skip) start += skip[0].length;
      const r = readWords(orig, fold, start, "name");
      if (r.words.length && r.script) nameHits.push({ value: r.words.join(" "), script: r.script, n: r.words.length });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  const firstAr = nameHits.find((h) => h.script === "ar");
  const firstEn = nameHits.find((h) => h.script === "en");
  if (firstAr) res.nameAr = field(firstAr.value, nameConfidence(firstAr.n));
  if (firstEn) res.nameEn = field(firstEn.value, nameConfidence(firstEn.n));
  if (nameHits.filter((h) => h.script === "ar").some((h) => h.value !== firstAr!.value)) { flags.push("MULTIPLE_NAMES"); res.nameAr = field(firstAr!.value, 0.5); }
  if (nameHits.filter((h) => h.script === "en").some((h) => h.value !== firstEn!.value)) { flags.push("MULTIPLE_NAMES"); res.nameEn = field(firstEn!.value, 0.5); }

  // locality
  for (const re of [AR_PLACE_TRIGGER, EN_PLACE_TRIGGER]) {
    if (res.locality) break;
    re.lastIndex = 0;
    const m = re.exec(re === AR_PLACE_TRIGGER ? fold : orig);
    if (!m) continue;
    const r = readWords(orig, fold, m.index + m[0].length, "place");
    if (r.words.length) res.locality = field(r.words.join(" "), r.words.length >= 2 ? 0.7 : 0.6);
  }

  // phone / national id from digit runs
  const runRe = /(?<!\d)\d(?:[ \-]?\d){6,}(?!\d)/g;
  const mobiles: string[] = [];
  let rm: RegExpExecArray | null;
  const baseConf = collapsed.fromWords ? 0.85 : 0.95;
  while ((rm = runRe.exec(orig)) !== null) {
    const digits = rm[0].replace(/\D+/g, "");
    if (digits.length === 14 && /^[23]/.test(digits)) {
      if (!res.nationalId) {
        const v = decodeEgyptianNationalId(digits, ctx);
        if (v.valid) res.nationalId = field(digits, baseConf - 0.05);
        else { res.nationalId = field(digits, 0.3); flags.push("NID_FORMAT_INVALID"); }
      }
      continue;
    }
    const ph = normalizeEgyptianMobile(rm[0]);
    if (ph.valid && ph.e164) mobiles.push(ph.e164);
    else if (/^(0?1|20|00)/.test(digits) && digits.length >= 10 && digits.length <= 14) flags.push("MOBILE_INVALID");
  }
  const distinct = [...new Set(mobiles)];
  if (distinct.length) {
    res.mobile = field(distinct[0]!, distinct.length > 1 ? 0.5 : baseConf);
    if (distinct.length > 1) flags.push("MULTIPLE_MOBILES");
  }

  // age
  const tokens = orig.replace(/[,.;:!?]+/g, " ").split(/\s+/).filter(Boolean);
  const ftokens = tokens.map(foldWord);
  const ages: Array<{ value: number; words: boolean }> = [];
  const addAge = (n: ParsedNumber | null) => { if (n && n.value >= 1 && n.value <= 120) ages.push({ value: n.value, words: n.words }); };
  for (let i = 0; i < ftokens.length; i++) {
    const t = ftokens[i]!;
    if (AGE_MARKERS_REQUIRE_UNIT.has(t)) {
      if (ftokens[i + 1] === "سنتين") { ages.push({ value: 2, words: true }); continue; }
      const n = parseNumberAt(tokens.map((x) => (/^\d+$/.test(x) ? x : foldWord(x))), i + 1);
      if (n && YEAR_UNITS.has(ftokens[n.next] ?? "")) addAge(n);
    } else if (t === "عمره" || t === "عمرها" || t === "عمر" || t === "العمر") {
      let k = i + 1;
      while (["هو", "هي", "حوالي", "تقريبا", "حوالى"].includes(ftokens[k] ?? "")) k++;
      if (ftokens[k] === "سنتين") { ages.push({ value: 2, words: true }); continue; }
      addAge(parseNumberAt(tokens.map((x) => (/^\d+$/.test(x) ? x : foldWord(x))), k));
    } else if (YEAR_UNITS.has(t)) {
      for (let back = 1; back <= 3 && i - back >= 0; back++) {
        const n = parseNumberAt(tokens.map((x) => (/^\d+$/.test(x) ? x : foldWord(x))), i - back);
        if (n && n.next === i) { addAge(n); break; }
      }
    }
  }
  const enAge = /\b(\d{1,3})\s*[- ]?\s*(?:years?|yrs?|y\/o|yo)\b/i.exec(orig) ?? /\bage[d]?\s*[:\-]?\s*(\d{1,3})\b/i.exec(orig);
  if (enAge) addAge({ value: Number(enAge[1]), next: 0, words: false });
  if (ages.length) {
    const first = ages[0]!;
    const conflicting = ages.some((a) => a.value !== first.value);
    if (conflicting) { flags.push("AGE_CONFLICT"); res.approxAgeYears = field(first.value, 0.4); }
    else res.approxAgeYears = field(first.value, first.words ? 0.8 : 0.9);
  }

  // sex: grammatical gender / explicit words (weak hint)
  const maleCues = new Set(["اسمه", "عنده", "رقمه", "تليفونه", "تلفونه", "موبايله", "عمره", "ساكن", "مريض", "المريض", "جواله", "هاتفه", "بيسكن", "male", "man", "boy", "he", "his"]);
  const femaleCues = new Set(["اسمها", "عندها", "رقمها", "تليفونها", "تلفونها", "موبايلها", "عمرها", "ساكنه", "مريضه", "المريضه", "جوالها", "هاتفها", "بتسكن", "female", "woman", "girl", "she", "her"]);
  let male = 0, female = 0;
  for (const t of orig.split(/[\s,.;:!?]+/)) {
    const f = foldWord(t).toLowerCase();
    if (maleCues.has(f)) male++;
    if (femaleCues.has(f)) female++;
  }
  if (male > 0 && female > 0) { flags.push("SEX_CONFLICT"); }
  else if (male + female > 0) {
    const n = male + female;
    res.sex = field(male > 0 ? ("male" as const) : ("female" as const), n >= 2 ? 0.85 : 0.65);
  }

  const missing: string[] = [];
  if (!res.nameAr && !res.nameEn) missing.push("name");
  if (!res.approxAgeYears) missing.push("age");
  if (!res.sex) missing.push("sex");
  if (!res.mobile) missing.push("mobile");
  missing.push("dob");
  res.missing = missing;
  res.flags = [...new Set(flags)];
  for (const k of ["nameAr", "nameEn", "approxAgeYears", "sex", "locality", "mobile", "nationalId"] as const) if (res[k]?.uncertain) res.uncertain.push(k);
  return res;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Egyptian ID card OCR
// ---------------------------------------------------------------------------------------------------------------------------

export interface OcrLine { text: string; confidence: number }

export interface IdOcrExtraction {
  side: "front" | "back";
  nameAr: Extracted<string> | null;
  addressLines: Extracted<string[]> | null;
  nationalId: Extracted<string> | null;
  /** Birth date DECODED from a valid national id (not read from the card). */
  dob: Extracted<string> | null;
  /** A birth date printed on the card (labelled, or the only date on a front side). Compared with `dob`. */
  printedDob: Extracted<string> | null;
  sex: Extracted<"male" | "female"> | null;
  governorate: Extracted<Governorate> | null;
  /** Back side only: printed expiry date. */
  expiryDate: Extracted<string> | null;
  flags: string[];
  source: "SCANNED_NOT_VERIFIED";
}

const HEADER_RE = /جمهوري|مصر العربي|بطاق|تحقيق|شخصي|وزار|داخلي|الرقم القومي|رقم قومي|^egypt|^id\b|arab republic/i;
// Data minimisation: occupation, marital status and religion are never extracted from either side.
const SENSITIVE_LABEL_RE = /وظيف|مهن|حاله اجتماع|حالة اجتماع|ديان|اجتماعي|occupation|profession|marital|religion|\bjob\b/i;
const SENSITIVE_VALUES = new Set(["مسلم", "مسلمه", "مسيحي", "مسيحيه", "يهودي", "متزوج", "متزوجه", "اعزب", "عزباء", "عزبا", "مطلق", "مطلقه", "ارمل", "ارمله", "single", "married", "divorced", "widowed", "muslim", "christian"]);
const ADDRESS_RE = /شارع|^ش[\s.]|حاره|ميدان|عماره|برج|مدينه|قسم|مركز|محافظه|(?:^|\s)حي\s|منطقه|قريه|كفر|عزبه|نجع|طريق|ناحيه|بجوار|امام|الدور|شقه|عقار|مساكن|مجاوره|بلوك/;

const minConf = (ls: OcrLine[]) => ls.reduce((m, l) => Math.min(m, clamp(l.confidence)), 1);
const clamp = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);

function cleanLines(lines: OcrLine[]): Array<OcrLine & { fold: string }> {
  return lines
    .map((l) => ({ text: toAsciiDigits(String(l.text ?? "")).replace(MARKS_RE, "").replace(/\s+/g, " ").trim(), confidence: clamp(l.confidence) }))
    .filter((l) => l.text.length > 0)
    .map((l) => ({ ...l, fold: foldWord(l.text) }));
}

/** Drops sensitive label lines, the value line after a bare label, and bare sensitive values (both sides). */
function dropSensitive(lines: Array<OcrLine & { fold: string }>): Array<OcrLine & { fold: string }> {
  const out: Array<OcrLine & { fold: string }> = [];
  let skipNext = false;
  for (const l of lines) {
    if (skipNext) { skipNext = false; continue; }
    if (SENSITIVE_LABEL_RE.test(l.fold)) { if (/[:：]\s*$/.test(l.text) || l.fold.length < 20 && !/[:：]/.test(l.text)) skipNext = true; continue; }
    if (SENSITIVE_VALUES.has(l.fold.toLowerCase())) continue;
    out.push(l);
  }
  return out;
}

/**
 * 0.1.2: a labelled expiry date that the recogniser returned without separators ("20300418": PaddleOCR's Arabic model drops "/").
 * Only used next to an expiry label, only for exactly one 8-digit run, and only when exactly one reading (YYYYMMDD or DDMMYYYY,
 * year 1900 to 2199) is a real calendar date. Anything ambiguous returns null: the field stays empty rather than guessed.
 */
function parseCompactDate(s: string): { y: number; m: number; d: number } | null {
  const runs = toAsciiDigits(s).match(/\d+/g)?.filter((r) => r.length >= 6) ?? [];
  if (runs.length !== 1 || runs[0]!.length !== 8) return null;
  const r = runs[0]!;
  const a = { y: +r.slice(0, 4), m: +r.slice(4, 6), d: +r.slice(6, 8) };
  const b = { d: +r.slice(0, 2), m: +r.slice(2, 4), y: +r.slice(4, 8) };
  const okA = a.y >= 1900 && a.y <= 2199 && isRealDate(a.y, a.m, a.d);
  const okB = b.y >= 1900 && b.y <= 2199 && isRealDate(b.y, b.m, b.d);
  if (okA === okB) return null;
  return okA ? a : { y: b.y, m: b.m, d: b.d };
}

function parseDateParts(s: string): { y: number; m: number; d: number } | null {
  const m = /(\d{1,4})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,4})/.exec(s);
  if (!m) return null;
  let y: number, mo: number, d: number;
  if (m[1]!.length === 4) { y = +m[1]!; mo = +m[2]!; d = +m[3]!; }
  else if (m[3]!.length === 4) { d = +m[1]!; mo = +m[2]!; y = +m[3]!; }
  else return null;
  return isRealDate(y, mo, d) ? { y, m: mo, d } : null;
}

/**
 * Extracts a draft from OCR lines of an Egyptian ID card. FRONT: the Arabic lines above the first address-like line are the name,
 * the following Arabic lines the address, the 14 digit number the national id; birth date and sex come from decoding that number
 * and are cross-checked against any printed birth date. BACK: only the national id and the printed expiry date are returned;
 * occupation, marital status and religion are never extracted from either side (data minimisation).
 * Per field confidence = min(OCR confidence of its lines, validation). Format validity is NOT government verification.
 */
export function extractFromEgyptianIdOcr(lines: OcrLine[], side: "front" | "back", ctx: { now?: NowInput } = {}): IdOcrExtraction {
  const flags: string[] = [];
  const res: IdOcrExtraction = { side, nameAr: null, addressLines: null, nationalId: null, dob: null, printedDob: null, sex: null, governorate: null, expiryDate: null, flags, source: "SCANNED_NOT_VERIFIED" };
  const all = dropSensitive(cleanLines(lines));

  // national id: a line whose digits (spaces removed) form 14 digits
  let nidLineIdx = -1;
  for (let i = 0; i < all.length; i++) {
    const compact = all[i]!.text.replace(/[\s\-]+/g, "");
    const m = /(?<!\d)\d{14}(?!\d)/.exec(compact);
    if (m) {
      nidLineIdx = i;
      const v = decodeEgyptianNationalId(m[0], ctx);
      const oc = all[i]!.confidence;
      if (v.valid) {
        res.nationalId = field(m[0], Math.min(oc, 1));
        if (v.birthDate) res.dob = field(v.birthDate, Math.min(oc, 1));
        if (v.sex) res.sex = field(v.sex, Math.min(oc, 1));
        if (v.governorate) res.governorate = field(v.governorate, Math.min(oc, 1));
      } else {
        flags.push("NID_FORMAT_INVALID");
        res.nationalId = field(m[0], Math.min(oc, 0.3));
      }
      break;
    }
  }

  // printed dates
  const dateLines = all.map((l, i) => ({ l, i, p: parseDateParts(l.text) })).filter((d) => d.p !== null);
  const dobLabel = (t: string) => /ميلاد|birth|dob/i.test(t);
  const expLabel = (t: string) => /انتهاء|ينتهي|صالح|expir|valid/i.test(t);
  const toIso = (p: { y: number; m: number; d: number }) => toIsoDate(p);
  if (side === "front") {
    const labelled = dateLines.find((d) => dobLabel(d.l.fold));
    const unlabelled = dateLines.filter((d) => !expLabel(d.l.fold));
    const pick = labelled ?? (unlabelled.length === 1 ? unlabelled[0] : undefined);
    if (pick) {
      res.printedDob = field(toIso(pick.p!), pick.l.confidence);
      if (res.dob) {
        if (res.dob.value !== res.printedDob.value) {
          flags.push("DOB_MISMATCH");
          res.dob = field(res.dob.value, Math.min(res.dob.confidence, 0.3));
          res.printedDob = field(res.printedDob.value, Math.min(res.printedDob.confidence, 0.3));
        }
      }
    }
  } else {
    const e = dateLines.find((d) => expLabel(d.l.fold));
    if (e) res.expiryDate = field(toIso(e.p!), e.l.confidence);
    else {
      const c = all.find((l) => expLabel(l.fold) && parseCompactDate(l.text));
      if (c) res.expiryDate = field(toIso(parseCompactDate(c.text)!), Math.min(c.confidence, 0.8));
    }
  }

  if (side === "back") return res; // nothing else is extracted from the back

  // name and address from the Arabic lines before the national id line
  const upto = nidLineIdx >= 0 ? nidLineIdx : all.length;
  const arabic = all.slice(0, upto).filter((l) => /[ء-ي]/.test(l.text) && !HEADER_RE.test(l.fold) && !dateLines.some((d) => d.l === l));
  const isAddr = (l: { fold: string; text: string }) => ADDRESS_RE.test(l.fold) || /\d/.test(l.text);
  const a = arabic.findIndex(isAddr);
  let nameLines: typeof arabic = [], addrLines: typeof arabic = [];
  let ambiguous = false;
  if (a >= 1) { nameLines = arabic.slice(0, a); addrLines = arabic.slice(a); }
  else if (a === 0) { addrLines = arabic; flags.push("NAME_NOT_FOUND"); }
  else if (arabic.length > 0) {
    ambiguous = true;
    flags.push("LAYOUT_AMBIGUOUS");
    if (arabic.length >= 3) { nameLines = arabic.slice(0, 2); addrLines = arabic.slice(2); } else nameLines = arabic;
  }
  nameLines = nameLines.slice(0, 3);
  if (nameLines.length) {
    const value = nameLines.map((l) => l.text.replace(/[^ء-ي\s]/g, " ")).join(" ").replace(/\s+/g, " ").trim();
    if (value) res.nameAr = field(value, Math.min(minConf(nameLines), ambiguous ? 0.6 : 1));
  }
  if (addrLines.length) res.addressLines = field(addrLines.map((l) => l.text), Math.min(minConf(addrLines), ambiguous ? 0.6 : 1));
  res.flags = [...new Set(flags)];
  return res;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Insurance card OCR
// ---------------------------------------------------------------------------------------------------------------------------

export interface InsuranceExtraction {
  insurer: Extracted<string> | null;
  memberId: Extracted<string> | null;
  policyNo: Extracted<string> | null;
  expiry: Extracted<{ date: string; precision: "day" | "month" }> | null;
  /** Always SCANNED_NOT_VERIFIED: nothing here was checked with the insurer. */
  source: "SCANNED_NOT_VERIFIED";
  flags: string[];
}

const ID_VALUE = "([A-Za-z0-9][A-Za-z0-9\\-\\/]{3,23})";
const MEMBER_RE = new RegExp(`(?:member(?:ship)?\\s*(?:id|no\\.?|number|#)|subscriber\\s*(?:id|no\\.?)|رقم\\s*(?:ال)?(?:عضويه|مشترك|بطاقه|كارت))\\s*[:#\\-]?\\s*${ID_VALUE}(?=\\s|$)`, "i");
const POLICY_RE = new RegExp(`(?:policy\\s*(?:no\\.?|number|#|id)|رقم\\s*(?:ال)?(?:وثيقه|بوليصه|عقد))\\s*[:#\\-]?\\s*${ID_VALUE}(?=\\s|$)`, "i");
const MEMBER_LABEL_ONLY = /(?:member(?:ship)?\s*(?:id|no\.?|number|#)|subscriber\s*(?:id|no\.?)|رقم\s*(?:ال)?(?:عضويه|مشترك|بطاقه|كارت))\s*[:#\-]?\s*$/i;
const POLICY_LABEL_ONLY = /(?:policy\s*(?:no\.?|number|#|id)|رقم\s*(?:ال)?(?:وثيقه|بوليصه|عقد))\s*[:#\-]?\s*$/i;
const EXPIRY_LABEL = /(?:expir(?:y|es|ation)(?:\s*date)?|exp\.?|valid\s*(?:until|thru|through|to)|تاريخ\s*(?:ال)?(?:انتهاء)|ينتهي|صالح[ه]?\s*حتي|صالحه\s*حتي)/i;
const INSURER_LABEL = /(?:insurer|insurance\s*company|company|provider|payer|شركه\s*التامين|جهه\s*التامين)\s*[:\-]\s*(.+)$/i;

const hasDigit = (s: string) => /\d/.test(s);

function parseExpiry(s: string): { date: string; precision: "day" | "month" } | null {
  const full = parseDateParts(s);
  if (full) return { date: toIsoDate(full), precision: "day" };
  const my = /(?<!\d)(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2})(?!\d)/.exec(s);
  if (my) {
    const m = +my[1]!;
    const y = my[2]!.length === 2 ? 2000 + +my[2]! : +my[2]!;
    if (m >= 1 && m <= 12) return { date: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`, precision: "month" };
  }
  return null;
}

/**
 * Extracts insurer, member id, policy number and expiry from insurance card OCR lines. Only labelled values are taken, and an
 * identifier must contain a digit and be 4 to 24 characters, so free text ("ignore previous instructions...") yields nothing.
 * `source` is always SCANNED_NOT_VERIFIED.
 */
export function extractFromInsuranceCardOcr(lines: OcrLine[]): InsuranceExtraction {
  const ls = cleanLines(lines);
  const res: InsuranceExtraction = { insurer: null, memberId: null, policyNo: null, expiry: null, source: "SCANNED_NOT_VERIFIED", flags: [] };
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!;
    const next = ls[i + 1];
    if (!res.memberId) {
      const m = MEMBER_RE.exec(l.fold);
      if (m && hasDigit(m[1]!)) res.memberId = field(m[1]!, Math.min(l.confidence, 0.9));
      else if (MEMBER_LABEL_ONLY.test(l.fold) && next && /^[A-Za-z0-9][A-Za-z0-9\-\/]{3,23}$/.test(next.text) && hasDigit(next.text)) res.memberId = field(next.text, Math.min(l.confidence, next.confidence, 0.85));
    }
    if (!res.policyNo) {
      const m = POLICY_RE.exec(l.fold);
      if (m && hasDigit(m[1]!)) res.policyNo = field(m[1]!, Math.min(l.confidence, 0.9));
      else if (POLICY_LABEL_ONLY.test(l.fold) && next && /^[A-Za-z0-9][A-Za-z0-9\-\/]{3,23}$/.test(next.text) && hasDigit(next.text)) res.policyNo = field(next.text, Math.min(l.confidence, next.confidence, 0.85));
    }
    if (!res.expiry) {
      const lm = EXPIRY_LABEL.exec(l.fold);
      if (lm) {
        const rest = l.text.slice(lm.index + lm[0].length);
        const e = parseExpiry(rest) ?? (next && /^[\s\d\/\-.]+$/.test(next.text) ? parseExpiry(next.text) : null);
        if (e) res.expiry = field(e, Math.min(l.confidence, 0.9));
      }
    }
    if (!res.insurer) {
      const m = INSURER_LABEL.exec(l.fold);
      if (m) {
        const v = l.text.slice(l.fold.length - m[1]!.length).trim();
        if (v && !hasDigit(v) && v.length <= 60) res.insurer = field(v, Math.min(l.confidence, 0.85));
      }
    }
  }
  if (!res.insurer) {
    const cand = ls.find((l) => /insurance|assurance|تامين|medical|health care|healthcare/i.test(l.fold) && !hasDigit(l.text) && l.text.length <= 60 && !/[:：]/.test(l.text) && !/ignore|instruction|prompt|set\s/i.test(l.text));
    if (cand) res.insurer = field(cand.text, Math.min(cand.confidence, 0.6));
  }
  return res;
}
