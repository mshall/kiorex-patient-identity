/**
 * Name normalisation and comparison keys for Arabic and Latin (Egyptian transliteration) names.
 *
 * LIMITATIONS (read before relying on any key):
 *  - Transliteration keys are a HEURISTIC. They fold common Egyptian spelling variants; they do not model real phonology.
 *    Distinct names can share a key (Samir/Samar, Hamed/Hamid) and one name can have several keys (Yusuf/Youssef differ by vowel).
 *  - The consonant skeleton drops vowels and the Arabic letter ع, so it is a weak, many-to-one key. Use it to block and to
 *    compare across scripts, never to identify a person.
 *  - No key ever "corrects" a name: nothing here invents letters that were not in the input.
 */

/** Tashkeel (harakat), Quranic marks and tatweel (kashida). */
const MARKS_RE = /[ً-ٰٟۖ-ۭـ]/g;

/**
 * Letter folding applied by `normalizeArabicName` (each rule is deliberate and documented):
 *  أ إ آ ٱ -> ا   alef with hamza / madda / wasla are written inconsistently
 *  ى -> ي         alef maqsura vs yeh (very common in Egyptian typing)
 *  ة -> ه         teh marbuta vs heh at word end
 *  ؤ -> و         hamza on waw
 *  ئ -> ي         hamza on yeh
 *  ک -> ك, ی -> ي, ہ/ھ -> ه   Persian/Urdu keyboard variants
 * A stand alone hamza (ء) is kept: removing it would merge different names.
 */
const LETTER_MAP: Record<string, string> = {
  "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
  "ى": "ي", "ی": "ي", "ې": "ي",
  "ة": "ه", "ہ": "ه", "ھ": "ه",
  "ؤ": "و",
  "ئ": "ي",
  "ک": "ك",
};

/** Leading honorifics removed when `stripPrefixes` is on (already in folded form). "السيد" is NOT here: it is also a common given name. */
const HONORIFICS = new Set([
  "د", "دكتور", "دكتوره", "الدكتور", "الدكتوره",
  "استاذ", "استاذه", "الاستاذ", "الاستاذه",
  "حاج", "حاجه", "الحاج", "الحاجه",
  "مهندس", "مهندسه", "المهندس", "المهندسه",
  "الشيخ", "مدام", "مستر", "الست",
]);

export interface NormalizeArabicOptions {
  /** Remove leading honorifics (دكتور, استاذ, الحاج, مهندس ...). Default false. */
  stripPrefixes?: boolean;
}

function foldArabicLetters(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFKC").replace(MARKS_RE, "")) out += LETTER_MAP[ch] ?? ch;
  return out;
}

/** Splits already folded, Arabic-letters-only text into tokens and joins "عبد" with what follows it (عبد الله -> عبدالله, عبد ال رحمن -> عبدالرحمن). */
function joinAbd(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === "عبد" && i + 1 < tokens.length) {
      if (tokens[i + 1] === "ال" && i + 2 < tokens.length) {
        out.push(t + "ال" + tokens[i + 2]!);
        i += 2;
      } else {
        out.push(t + tokens[i + 1]!);
        i += 1;
      }
    } else out.push(t);
  }
  return out;
}

/**
 * Normalises an Arabic name for comparison: NFKC, remove tashkeel and tatweel, fold letters (see LETTER_MAP), drop every
 * character that is not an Arabic letter (digits, punctuation, Latin), collapse whitespace, join "عبد" compounds,
 * optionally strip leading honorifics. Returns "" for input with no Arabic letters. Never throws, never invents letters.
 */
export function normalizeArabicName(input: string, opts: NormalizeArabicOptions = {}): string {
  const letters = foldArabicLetters(input ?? "").replace(/[^ء-ي]+/g, " ").trim();
  if (!letters) return "";
  let tokens = joinAbd(letters.split(/\s+/));
  if (opts.stripPrefixes) {
    while (tokens.length > 1 && HONORIFICS.has(tokens[0]!)) tokens = tokens.slice(1);
  }
  return tokens.join(" ");
}

/** Splits a normalised name (Arabic or Latin) into tokens. */
export function tokenizeName(normalized: string): string[] {
  return normalized.split(/\s+/).filter((t) => t.length > 0);
}

/** Lowercase, strip accents, hyphens/apostrophes/punctuation to nothing or space, collapse whitespace. "Abd-El Rahman" -> "abd el rahman". */
export function normalizeLatinName(input: string): string {
  return (input ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[-_/]+/g, " ")
    .replace(/['’`´.]+/g, "")
    .replace(/[^a-z\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------------------------------------
// Latin transliteration keys
// ---------------------------------------------------------------------------------------------------------------------------

const ABD_TOKEN_RE = /^abd(?:e|u|a|i)?l?$/;
const ARTICLE_TOKENS = new Set(["el", "al", "ul", "il", "l"]);

/** Digraph folding shared by keys and skeletons. */
function digraphs(s: string): string {
  return s
    .replace(/ph/g, "f").replace(/kh/g, "x").replace(/gh/g, "g").replace(/sh/g, "$").replace(/ch/g, "$")
    .replace(/th/g, "t").replace(/dh/g, "d").replace(/ck/g, "k")
    .replace(/q/g, "k").replace(/c/g, "k").replace(/j/g, "g");
}

/** Folds ONE latin token (no spaces). Vowel runs collapse to `a` (unrounded) or `u` (run contains o/u); doubles collapse; final h after a vowel and a final silent e are dropped. */
function foldKeyToken(token: string): string {
  let s = digraphs(token.toLowerCase());
  s = s.replace(/^y(?=[aeiou])/, "Y");
  if (s.length > 3 && /[^aeiouy]e$/.test(s)) s = s.slice(0, -1);
  s = s.replace(/[aeiouy]+/g, (run) => (/[ou]/.test(run) ? "u" : "a"));
  s = s.replace(/Y/g, "y");
  s = s.replace(/(.)\1+/g, "$1");
  if (s.length > 2 && /[aeiou]h$/.test(s)) s = s.slice(0, -1);
  return s;
}

function stripArticlePrefix(token: string, minRest: number): string {
  const m = /^(?:el|al|ul|il)(.+)$/.exec(token);
  return m && m[1]!.length >= minRest ? m[1]! : token;
}

interface LatinUnit { raw: string; compound: boolean }

/** Merges abd/abdel/abdul/abd el ... compounds and drops stand alone articles. Returns units of raw lowercase tokens. */
function latinUnits(latin: string): LatinUnit[] {
  const tokens = tokenizeName(normalizeLatinName(latin));
  const units: LatinUnit[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (ABD_TOKEN_RE.test(t) && i + 1 < tokens.length) {
      let j = i + 1;
      let article = "";
      if (ARTICLE_TOKENS.has(tokens[j]!) && j + 1 < tokens.length) { article = tokens[j]!; j += 1; }
      // "abdel/abdul/abdal" already contain the article; plain "abd" gets one only from a following el/al token
      units.push({ raw: "abd" + (article || t.length > 3 ? "l" : "") + tokens[j]!, compound: true });
      i = j;
      continue;
    }
    if (ARTICLE_TOKENS.has(t)) continue;
    const m = /^abd(.{2,})$/.exec(t);
    if (m) { units.push({ raw: t, compound: true }); continue; }
    units.push({ raw: t, compound: false });
  }
  return units;
}

/** Phonetic-ish key of one latin token (see `transliterationKeys`). */
export function transliterationKey(token: string): string {
  const t = normalizeLatinName(token).replace(/\s+/g, "");
  if (!t) return "";
  const m = /^abd(.{2,})$/.exec(t);
  if (m) {
    const rest = m[1]!.replace(/^l/, "");
    return "abd" + foldKeyToken(stripArticlePrefix(rest, 2));
  }
  return foldKeyToken(stripArticlePrefix(t, 3));
}

/**
 * Per token phonetic keys for a latin name. Folds: Mohamed/Mohammed/Muhammad/Mohamad -> one key, Ahmed/Ahmad, Mahmoud/Mahmud,
 * Abdel/Abdul/Abd El/Abd-el (+ rest: Abdelrahman = Abd El Rahman), ou/oo/u, ee/ea/i/e vowel runs, ph/f, kh, gh, sh, th, j/g,
 * q/k/c, final h, final silent e, double letters, the article el-/al- (separate token or glued prefix with 3+ letters after it).
 * Heuristic: see the module limitations.
 */
export function transliterationKeys(latin: string): string[] {
  const out: string[] = [];
  for (const u of latinUnits(latin)) {
    const k = transliterationKey(u.raw);
    if (k) out.push(k);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Consonant skeletons (cross script)
// ---------------------------------------------------------------------------------------------------------------------------

function squeeze(s: string): string {
  return s.replace(/(.)\1+/g, "$1");
}

/** Skeleton of one latin token: consonants after digraph folding, a leading vowel kept as `a`, initial y/w kept, final h dropped. */
function latinSkeletonToken(token: string): string {
  let s = digraphs(token.toLowerCase());
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const isVowel = "aeiou".includes(ch);
    if (i === 0) {
      if (isVowel) { out += "a"; continue; }
      if ((ch === "y" || ch === "w") && i + 1 < s.length && "aeiou".includes(s[i + 1]!)) { out += ch; continue; }
    }
    if (isVowel || ch === "y" || ch === "w") continue;
    out += ch;
  }
  out = squeeze(out);
  if (out.length > 1 && s.endsWith("h") && out.endsWith("h")) out = out.slice(0, -1);
  return out;
}

/** Consonant skeleton tokens of a latin name (compound "abd el rahman" is one unit and keeps the article l). */
export function latinSkeletonTokens(latin: string): string[] {
  const out: string[] = [];
  for (const u of latinUnits(latin)) {
    const raw = u.compound ? u.raw : stripArticlePrefix(u.raw, 3);
    const k = latinSkeletonToken(raw);
    if (k) out.push(k);
  }
  return out;
}

const AR_CONSONANT: Record<string, string> = {
  "ب": "b", "ت": "t", "ث": "t", "ج": "g", "ح": "h", "خ": "x", "د": "d", "ذ": "z", "ر": "r", "ز": "z", "س": "s", "ش": "$",
  "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "غ": "g", "ف": "f", "ق": "k", "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h",
};

function arabicSkeletonToken(token: string, keepArticle: boolean): string {
  let t = token;
  if (!keepArticle && t.startsWith("ال") && t.length - 2 >= 3) t = t.slice(2);
  let out = "";
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (i === 0) {
      if (ch === "ا" || ch === "ع" || ch === "ء") { out += "a"; continue; }
      if (ch === "و") { out += "w"; continue; }
      if (ch === "ي") { out += "y"; continue; }
    }
    const c = AR_CONSONANT[ch];
    if (c) out += c;
  }
  out = squeeze(out);
  if (out.length > 1 && t.endsWith("ه") && out.endsWith("h")) out = out.slice(0, -1);
  return out;
}

/** Skeleton tokens of an Arabic name (normalised first). Comparable with `latinSkeletonTokens` output. */
export function arabicSkeletonTokens(arabic: string): string[] {
  const norm = normalizeArabicName(arabic);
  if (!norm) return [];
  return tokenizeName(norm)
    .map((t) => arabicSkeletonToken(t, t.startsWith("عبد") && t.length > 3))
    .filter((t) => t.length > 0);
}

/** Rough latin consonant skeleton of an Arabic name, space separated per token. محمد -> "mhmd" like Mohamed. Many-to-one: see limitations. */
export function arabicToLatinKey(arabic: string): string {
  return arabicSkeletonTokens(arabic).join(" ");
}

/** Skeleton key of a latin name in the same alphabet as `arabicToLatinKey`. */
export function latinSkeletonKey(latin: string): string {
  return latinSkeletonTokens(latin).join(" ");
}

/** True when the string contains at least one Arabic letter. */
export function hasArabicLetters(s: string): boolean {
  return /[ء-ي]/.test(s ?? "");
}
