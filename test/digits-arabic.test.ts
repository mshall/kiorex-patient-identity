import { describe, expect, it } from "vitest";
import {
  ageInYears, arabicToLatinKey, dateAtAge, hasArabicLetters, latinSkeletonKey, normalizeArabicName, normalizeLatinName, stripNonDigits,
  toAsciiDigits, tokenizeName, transliterationKeys, isRealDate, parseIsoDate, IdentityError,
} from "../src/index.js";

describe("digits", () => {
  it("converts Arabic-Indic and Eastern digits", () => {
    expect(toAsciiDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(toAsciiDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(toAsciiDigits("رقم ١٢ abc")).toBe("رقم 12 abc");
  });
  it("strips non digits after conversion", () => {
    expect(stripNonDigits("+٢٠ (١٠) 123-4567 8")).toBe("2010123456 78".replace(" ", ""));
    expect(stripNonDigits("abc")).toBe("");
    expect(stripNonDigits("")).toBe("");
  });
});

describe("normalizeArabicName", () => {
  it("removes tashkeel and tatweel", () => {
    expect(normalizeArabicName("مُحَمَّد")).toBe("محمد");
    expect(normalizeArabicName("مــحــمــد")).toBe("محمد");
  });
  it("unifies alef forms", () => {
    expect(normalizeArabicName("أحمد")).toBe("احمد");
    expect(normalizeArabicName("إبراهيم")).toBe("ابراهيم");
    expect(normalizeArabicName("آمنة")).toBe("امنه");
    expect(normalizeArabicName("ٱلله")).toBe("الله");
  });
  it("folds ى ة ؤ ئ", () => {
    expect(normalizeArabicName("مصطفى")).toBe("مصطفي");
    expect(normalizeArabicName("فاطمة")).toBe("فاطمه");
    expect(normalizeArabicName("مؤمن")).toBe("مومن");
    expect(normalizeArabicName("شيماء")).toBe("شيماء");
    expect(normalizeArabicName("رئيس")).toBe("رييس");
  });
  it("collapses whitespace and drops non Arabic characters", () => {
    expect(normalizeArabicName("  أحمد   محمد\n علي ")).toBe("احمد محمد علي");
    expect(normalizeArabicName("Ahmed ١٢٣ أحمد!!")).toBe("احمد");
    expect(normalizeArabicName("")).toBe("");
    expect(normalizeArabicName("John")).toBe("");
  });
  it("joins عبد compounds", () => {
    expect(normalizeArabicName("عبد الله")).toBe("عبدالله");
    expect(normalizeArabicName("عبد الرحمن محمد")).toBe("عبدالرحمن محمد");
    expect(normalizeArabicName("محمد عبد العزيز")).toBe("محمد عبدالعزيز");
    expect(normalizeArabicName("عبد ال رحمن")).toBe("عبدالرحمن");
    expect(normalizeArabicName("عبدالله")).toBe("عبدالله");
  });
  it("strips honorific prefixes only when asked and keeps at least one token", () => {
    expect(normalizeArabicName("الدكتور أحمد علي")).toBe("الدكتور احمد علي");
    expect(normalizeArabicName("الدكتور أحمد علي", { stripPrefixes: true })).toBe("احمد علي");
    expect(normalizeArabicName("د. أحمد", { stripPrefixes: true })).toBe("احمد");
    expect(normalizeArabicName("الحاج مهندس محمود", { stripPrefixes: true })).toBe("محمود");
    expect(normalizeArabicName("الحاج", { stripPrefixes: true })).toBe("الحاج");
    // السيد is a common given name and is not stripped
    expect(normalizeArabicName("السيد محمد", { stripPrefixes: true })).toBe("السيد محمد");
  });
  it("tokenizes", () => {
    expect(tokenizeName("احمد  محمد")).toEqual(["احمد", "محمد"]);
    expect(tokenizeName("")).toEqual([]);
  });
  it("same name with different spellings normalises equal", () => {
    expect(normalizeArabicName("أَحْمَد  مُحَمَّد")).toBe(normalizeArabicName("احمد محمد"));
    expect(hasArabicLetters("abc")).toBe(false);
    expect(hasArabicLetters("a ب")).toBe(true);
  });
});

describe("latin names and transliteration keys", () => {
  it("normalizeLatinName", () => {
    expect(normalizeLatinName("  José-María  O'Neil ")).toBe("jose maria oneil");
    expect(normalizeLatinName("Abd-El  Rahman")).toBe("abd el rahman");
    expect(normalizeLatinName("A.B. Smith,")).toBe("ab smith");
    expect(normalizeLatinName("")).toBe("");
  });
  const same = (a: string, b: string) => expect(transliterationKeys(a)).toEqual(transliterationKeys(b));
  const differ = (a: string, b: string) => expect(transliterationKeys(a)).not.toEqual(transliterationKeys(b));
  it("folds Mohamed variants", () => {
    for (const v of ["Mohammed", "Muhammad", "Mohamad", "Mohamed", "MOHAMMAD"]) same("Mohamed", v);
  });
  it("folds Ahmed/Ahmad, Mahmoud/Mahmud, Hussein variants", () => {
    same("Ahmed", "Ahmad");
    same("Mahmoud", "Mahmud");
    same("Hussein", "Hosein");
    same("Hussein", "Hussain");
    same("Mostafa", "Moustafa");
    same("Nour", "Noor");
    same("Khaled", "Khalid");
    same("Ibrahim", "Ebrahim");
    same("Seif", "Saif");
  });
  it("folds Abdel / Abdul / Abd El / Abd-el compounds", () => {
    same("Abdelrahman", "Abdul Rahman");
    same("Abdelrahman", "Abd El Rahman");
    same("Abdelrahman", "Abd-el-Rahman");
    same("Abdelrahman", "Abdel Rahman");
    same("Abdullah", "Abdallah");
    same("Abdullah", "Abd Allah");
    same("Abdelaziz", "Abd El Aziz");
  });
  it("folds ph/f, double letters, final h, el/al article", () => {
    same("Phadi", "Fadi");
    same("Salah", "Sala");
    same("Hassan", "Hasan");
    same("Ahmed El Sayed", "Ahmed Elsayed");
    same("Ahmed Al-Sayed", "Ahmed el sayed");
  });
  it("keeps genuinely different names apart", () => {
    differ("Mohamed", "Mahmoud");
    differ("Ahmed", "Hamed");
    differ("Omar", "Amr");
    differ("Ali", "Omar");
  });
  it("returns one key per token and empty for empty input", () => {
    expect(transliterationKeys("Mohamed Ali Hassan")).toHaveLength(3);
    expect(transliterationKeys("")).toEqual([]);
  });
});

describe("cross script skeleton", () => {
  it("Arabic and Latin skeleton agree for common names", () => {
    const pairs: Array<[string, string]> = [
      ["محمد", "Mohamed"], ["محمد", "Muhammad"], ["أحمد", "Ahmed"], ["محمود", "Mahmoud"], ["مصطفى", "Mostafa"], ["علي", "Ali"],
      ["حسين", "Hussein"], ["إبراهيم", "Ibrahim"], ["خالد", "Khaled"], ["ياسمين", "Yasmin"], ["نور", "Nour"], ["فاطمة", "Fatma"],
      ["عبد الله", "Abdullah"], ["عبد الرحمن", "Abdelrahman"], ["عبد الرحمن", "Abd El Rahman"], ["السيد", "El Sayed"], ["دعاء", "Doaa"],
      ["علي حسن", "Ali Hassan"], ["طارق", "Tarek"], ["سلمى", "Salma"], ["مريم", "Mariam"],
    ];
    for (const [ar, en] of pairs) expect(arabicToLatinKey(ar), `${en}`).toBe(latinSkeletonKey(en));
  });
  it("documents the many to one limitation: Mohamed and Mahmoud share a skeleton", () => {
    expect(arabicToLatinKey("محمد")).toBe(arabicToLatinKey("محمود"));
  });
  it("is empty for empty or non matching input", () => {
    expect(arabicToLatinKey("")).toBe("");
    expect(arabicToLatinKey("abc")).toBe("");
    expect(latinSkeletonKey("")).toBe("");
  });
});

describe("dates", () => {
  it("real calendar dates", () => {
    expect(isRealDate(2000, 2, 29)).toBe(true);
    expect(isRealDate(1900, 2, 29)).toBe(false);
    expect(isRealDate(2023, 2, 29)).toBe(false);
    expect(isRealDate(2023, 4, 31)).toBe(false);
    expect(parseIsoDate("2020-13-01")).toBeNull();
    expect(parseIsoDate("2020-02-30")).toBeNull();
    expect(parseIsoDate("2020-02-29")).toEqual({ y: 2020, m: 2, d: 29 });
    expect(parseIsoDate(undefined)).toBeNull();
  });
  it("age in years", () => {
    expect(ageInYears("2000-06-15", "2026-06-14T00:00:00Z")).toBe(25);
    expect(ageInYears("2000-06-15", "2026-06-15T00:00:00Z")).toBe(26);
    expect(ageInYears("2030-01-01", "2026-01-01T00:00:00Z")).toBeNull();
    expect(ageInYears("garbage", "2026-01-01T00:00:00Z")).toBeNull();
  });
  it("date at age handles leap day births", () => {
    expect(dateAtAge("2008-02-29", 18)).toBe("2026-03-01");
    expect(dateAtAge("2008-05-10", 18)).toBe("2026-05-10");
    expect(() => dateAtAge("bad", 18)).toThrow(IdentityError);
  });
});
