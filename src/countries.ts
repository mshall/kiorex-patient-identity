import { toAsciiDigits } from "./digits.js";
import { isRealDate, toIsoDate, compareYmd, todayParts } from "./dates.js";
import { normalizeEgyptianMobile, type PhoneResult } from "./phone.js";
import { IdentityError, type NowInput } from "./util.js";

export type CountryCode = "EG" | "SA" | "AE" | (string & {});
export type Sex = "male" | "female";

export interface Governorate { code: string; nameEn: string; nameAr: string }

export interface DocumentType { code: string; labelEn: string; labelAr: string }

export interface DocumentValidation {
  valid: boolean;
  /** Stable codes, e.g. NID_NOT_14_DIGITS. Never contains the document value. */
  errors: string[];
  /** Canonical form of the document number when its shape was valid, otherwise null. */
  normalized: string | null;
}

/**
 * Decoded Egyptian National ID. FORMAT VALIDATION IS NOT GOVERNMENT VERIFICATION: nothing here proves the number was issued
 * to anyone, belongs to the person presenting it, or is still valid. Only structure, a real calendar date, a known governorate
 * code and a birth date that is not in the future are checked.
 */
export interface NationalIdResult {
  valid: boolean;
  errors: string[];
  /** YYYY-MM-DD when century digit and date are valid, otherwise null. */
  birthDate: string | null;
  sex: Sex | null;
  governorate: Governorate | null;
  /**
   * Always false. No official check digit algorithm for the 14th digit is published, so it is NOT verified.
   * A number can pass every check here and still be a typo or invented.
   */
  checkDigitVerified: false;
  /** Whether the not-in-the-future rule could be applied (a `now` was supplied). */
  futureDateChecked: boolean;
}

export interface AddressField { key: string; labelEn: string; labelAr: string; required: boolean }
export interface AddressSchema { fields: AddressField[]; governorates: Governorate[] }

export type NameOrderPart = "given" | "father" | "grandfather" | "family";

export interface CountryIdentityAdapter {
  country: CountryCode;
  /** `complete` = implemented and tested here. `scaffold` = document types and generic length checks only. */
  status: "complete" | "scaffold";
  callingCode: string;
  ageOfMajority: number;
  documentTypes: DocumentType[];
  validateDocument(type: string, value: string, ctx?: { now?: NowInput }): DocumentValidation;
  decodeNationalId?(value: string, ctx?: { now?: NowInput }): NationalIdResult;
  normalizeMobile(raw: string): PhoneResult;
  addressSchema: AddressSchema;
  nameOrder: NameOrderPart[];
}

// ---------------------------------------------------------------------------------------------------------------------------
// Egypt
// ---------------------------------------------------------------------------------------------------------------------------

/** Governorate codes used in digits 8-9 of the Egyptian National ID. 88 = born abroad (not a real address governorate). */
export const EG_GOVERNORATES: readonly Governorate[] = [
  { code: "01", nameEn: "Cairo", nameAr: "القاهرة" },
  { code: "02", nameEn: "Alexandria", nameAr: "الإسكندرية" },
  { code: "03", nameEn: "Port Said", nameAr: "بورسعيد" },
  { code: "04", nameEn: "Suez", nameAr: "السويس" },
  { code: "11", nameEn: "Damietta", nameAr: "دمياط" },
  { code: "12", nameEn: "Dakahlia", nameAr: "الدقهلية" },
  { code: "13", nameEn: "Sharqia", nameAr: "الشرقية" },
  { code: "14", nameEn: "Qalyubia", nameAr: "القليوبية" },
  { code: "15", nameEn: "Kafr El Sheikh", nameAr: "كفر الشيخ" },
  { code: "16", nameEn: "Gharbia", nameAr: "الغربية" },
  { code: "17", nameEn: "Monufia", nameAr: "المنوفية" },
  { code: "18", nameEn: "Beheira", nameAr: "البحيرة" },
  { code: "19", nameEn: "Ismailia", nameAr: "الإسماعيلية" },
  { code: "21", nameEn: "Giza", nameAr: "الجيزة" },
  { code: "22", nameEn: "Beni Suef", nameAr: "بني سويف" },
  { code: "23", nameEn: "Fayoum", nameAr: "الفيوم" },
  { code: "24", nameEn: "Minya", nameAr: "المنيا" },
  { code: "25", nameEn: "Asyut", nameAr: "أسيوط" },
  { code: "26", nameEn: "Sohag", nameAr: "سوهاج" },
  { code: "27", nameEn: "Qena", nameAr: "قنا" },
  { code: "28", nameEn: "Aswan", nameAr: "أسوان" },
  { code: "29", nameEn: "Luxor", nameAr: "الأقصر" },
  { code: "31", nameEn: "Red Sea", nameAr: "البحر الأحمر" },
  { code: "32", nameEn: "New Valley", nameAr: "الوادي الجديد" },
  { code: "33", nameEn: "Matrouh", nameAr: "مطروح" },
  { code: "34", nameEn: "North Sinai", nameAr: "شمال سيناء" },
  { code: "35", nameEn: "South Sinai", nameAr: "جنوب سيناء" },
  { code: "88", nameEn: "Born abroad", nameAr: "مولود خارج الجمهورية" },
];

/** Governorates for address pickers: the list above without the "born abroad" pseudo code 88. */
export const EG_ADDRESS_GOVERNORATES: readonly Governorate[] = EG_GOVERNORATES.filter((g) => g.code !== "88");

const EG_GOV_BY_CODE = new Map(EG_GOVERNORATES.map((g) => [g.code, g]));

export function egGovernorateByCode(code: string): Governorate | null {
  return EG_GOV_BY_CODE.get(code) ?? null;
}

/** Strips spaces, dashes and dots and converts Arabic/Persian digits. Letters are kept (and make a National ID invalid). */
function compact(value: string): string {
  return toAsciiDigits(String(value ?? "")).replace(/[\s\-.]+/g, "");
}

/**
 * Decodes and validates the structure of an Egyptian National ID (14 digits):
 *  digit 1: century (2 = 1900s, 3 = 2000s); digits 2-7: YYMMDD birth date (real calendar date, not after `now`);
 *  digits 8-9: governorate; digits 10-13: sequence, digit 13 odd = male, even = female; digit 14: check digit.
 * The check digit is NOT verified (no official algorithm is published): `checkDigitVerified` is always false.
 * Format validation is NOT government verification.
 * Pass `ctx.now` to enforce the not-in-the-future rule; without it that rule is skipped and `futureDateChecked` is false.
 */
export function decodeEgyptianNationalId(value: string, ctx: { now?: NowInput } = {}): NationalIdResult {
  const errors: string[] = [];
  const v = compact(value);
  const result: NationalIdResult = { valid: false, errors, birthDate: null, sex: null, governorate: null, checkDigitVerified: false, futureDateChecked: ctx.now !== undefined };
  if (!/^\d+$/.test(v)) { errors.push("NID_NON_DIGIT"); return result; }
  if (v.length !== 14) { errors.push("NID_NOT_14_DIGITS"); return result; }
  const century = v[0]!;
  const base = century === "2" ? 1900 : century === "3" ? 2000 : null;
  if (base === null) errors.push("NID_CENTURY_INVALID");
  if (base !== null) {
    const y = base + Number(v.slice(1, 3)), m = Number(v.slice(3, 5)), d = Number(v.slice(5, 7));
    if (!isRealDate(y, m, d)) errors.push("NID_DATE_INVALID");
    else {
      const ymd = { y, m, d };
      if (ctx.now !== undefined && compareYmd(ymd, todayParts(ctx.now)) > 0) errors.push("NID_DATE_IN_FUTURE");
      else result.birthDate = toIsoDate(ymd);
    }
  }
  const gov = egGovernorateByCode(v.slice(7, 9));
  if (!gov) errors.push("NID_GOVERNORATE_UNKNOWN");
  else result.governorate = gov;
  result.sex = Number(v[12]) % 2 === 1 ? "male" : "female";
  result.valid = errors.length === 0;
  if (!result.valid) { result.birthDate = errors.includes("NID_DATE_IN_FUTURE") ? null : result.birthDate; }
  return result;
}

/** Loose Egyptian passport shape: one letter followed by 8 digits (case and spaces ignored). Format only. */
export function validateEgyptianPassport(value: string): DocumentValidation {
  const v = compact(value).toUpperCase();
  const ok = /^[A-Z]\d{8}$/.test(v);
  return { valid: ok, errors: ok ? [] : ["PASSPORT_FORMAT_INVALID"], normalized: ok ? v : null };
}

const EG_ADDRESS_FIELDS: AddressField[] = [
  { key: "governorate", labelEn: "Governorate", labelAr: "المحافظة", required: false },
  { key: "city", labelEn: "City / Center", labelAr: "المدينة / المركز", required: false },
  { key: "district", labelEn: "District / Area", labelAr: "الحي / المنطقة", required: false },
  { key: "street", labelEn: "Street and building", labelAr: "الشارع والعقار", required: false },
];

export const EGYPT_ADAPTER: CountryIdentityAdapter = {
  country: "EG",
  status: "complete",
  callingCode: "+20",
  ageOfMajority: 18,
  documentTypes: [
    { code: "NATIONAL_ID", labelEn: "National ID", labelAr: "الرقم القومي" },
    { code: "PASSPORT", labelEn: "Passport", labelAr: "جواز السفر" },
  ],
  validateDocument(type, value, ctx) {
    if (type === "NATIONAL_ID") {
      const r = decodeEgyptianNationalId(value, ctx);
      return { valid: r.valid, errors: r.errors, normalized: r.errors.includes("NID_NON_DIGIT") || r.errors.includes("NID_NOT_14_DIGITS") ? null : compact(value) };
    }
    if (type === "PASSPORT") return validateEgyptianPassport(value);
    return { valid: false, errors: ["DOCUMENT_TYPE_UNKNOWN"], normalized: null };
  },
  decodeNationalId: decodeEgyptianNationalId,
  normalizeMobile: normalizeEgyptianMobile,
  addressSchema: { fields: EG_ADDRESS_FIELDS, governorates: [...EG_ADDRESS_GOVERNORATES] },
  nameOrder: ["given", "father", "grandfather", "family"],
};

// ---------------------------------------------------------------------------------------------------------------------------
// Scaffold adapters (SA, AE): document types and generic length checks ONLY. Not verified against any national specification.
// ---------------------------------------------------------------------------------------------------------------------------

function scaffoldMobile(callingCode: string, nationalLength: number, firstDigit: string) {
  return (raw: string): PhoneResult => {
    const t = toAsciiDigits(String(raw ?? "")).trim();
    const digits = t.replace(/\D+/g, "");
    if (!digits) return { e164: null, valid: false, reason: "EMPTY" };
    const cc = callingCode.slice(1);
    let national = digits;
    if (digits.startsWith("00" + cc)) national = digits.slice(2 + cc.length);
    else if (t.startsWith("+") || digits.startsWith("00")) {
      if (!digits.startsWith(cc)) return { e164: null, valid: false, reason: "NOT_SAME_COUNTRY" };
      national = digits.slice(cc.length);
    } else if (digits.startsWith(cc) && digits.length === cc.length + nationalLength) national = digits.slice(cc.length);
    else if (digits.startsWith("0")) national = digits.slice(1);
    if (national.length !== nationalLength) return { e164: null, valid: false, reason: "BAD_LENGTH" };
    if (!national.startsWith(firstDigit)) return { e164: null, valid: false, reason: "NOT_MOBILE" };
    return { e164: `${callingCode}${national}`, valid: true, reason: null };
  };
}

function lengthCheck(code: string, digitsLen: number | null, alnumRange: [number, number] | null) {
  return (value: string): DocumentValidation => {
    const v = compact(value);
    const ok = digitsLen !== null ? new RegExp(`^\\d{${digitsLen}}$`).test(v) : alnumRange !== null && new RegExp(`^[A-Za-z0-9]{${alnumRange[0]},${alnumRange[1]}}$`).test(v);
    return { valid: ok, errors: ok ? [] : [`${code}_LENGTH_INVALID`], normalized: ok ? v.toUpperCase() : null };
  };
}

function scaffold(opts: { country: CountryCode; callingCode: string; docs: Array<{ type: DocumentType; check: (v: string) => DocumentValidation }>; mobile: (raw: string) => PhoneResult; nameOrder: NameOrderPart[] }): CountryIdentityAdapter {
  const byType = new Map(opts.docs.map((d) => [d.type.code, d.check]));
  return {
    country: opts.country,
    status: "scaffold",
    callingCode: opts.callingCode,
    ageOfMajority: 18,
    documentTypes: opts.docs.map((d) => d.type),
    validateDocument(type, value) {
      const c = byType.get(type);
      return c ? c(value) : { valid: false, errors: ["DOCUMENT_TYPE_UNKNOWN"], normalized: null };
    },
    normalizeMobile: opts.mobile,
    addressSchema: { fields: [{ key: "region", labelEn: "Region", labelAr: "المنطقة", required: false }, { key: "city", labelEn: "City", labelAr: "المدينة", required: false }, { key: "street", labelEn: "Street", labelAr: "الشارع", required: false }], governorates: [] },
    nameOrder: opts.nameOrder,
  };
}

/** SAUDI ARABIA: scaffold only. National ID / Iqama are 10 digits (length check only, no prefix or checksum rule is applied). */
export const SAUDI_ADAPTER: CountryIdentityAdapter = scaffold({
  country: "SA",
  callingCode: "+966",
  docs: [
    { type: { code: "NATIONAL_ID", labelEn: "National ID", labelAr: "الهوية الوطنية" }, check: lengthCheck("NATIONAL_ID", 10, null) },
    { type: { code: "IQAMA", labelEn: "Iqama", labelAr: "الإقامة" }, check: lengthCheck("IQAMA", 10, null) },
    { type: { code: "PASSPORT", labelEn: "Passport", labelAr: "جواز السفر" }, check: lengthCheck("PASSPORT", null, [6, 9]) },
  ],
  mobile: scaffoldMobile("+966", 9, "5"),
  nameOrder: ["given", "father", "grandfather", "family"],
});

/** UNITED ARAB EMIRATES: scaffold only. Emirates ID is 15 digits (length check only). */
export const UAE_ADAPTER: CountryIdentityAdapter = scaffold({
  country: "AE",
  callingCode: "+971",
  docs: [
    { type: { code: "EMIRATES_ID", labelEn: "Emirates ID", labelAr: "الهوية الإماراتية" }, check: lengthCheck("EMIRATES_ID", 15, null) },
    { type: { code: "PASSPORT", labelEn: "Passport", labelAr: "جواز السفر" }, check: lengthCheck("PASSPORT", null, [6, 9]) },
  ],
  mobile: scaffoldMobile("+971", 9, "5"),
  nameOrder: ["given", "family"],
});

// ---------------------------------------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------------------------------------

const registry = new Map<string, CountryIdentityAdapter>();
registry.set("EG", EGYPT_ADAPTER);
registry.set("SA", SAUDI_ADAPTER);
registry.set("AE", UAE_ADAPTER);

/** Returns the adapter for an ISO 3166 alpha-2 code, or undefined (an unknown country is never guessed). */
export function getCountryAdapter(cc: string | null | undefined): CountryIdentityAdapter | undefined {
  return cc ? registry.get(cc.toUpperCase()) : undefined;
}

export function registerCountryAdapter(adapter: CountryIdentityAdapter): void {
  if (!/^[A-Z]{2}$/.test(adapter.country)) throw new IdentityError("COUNTRY_CODE_INVALID");
  registry.set(adapter.country, adapter);
}

export function listCountryAdapters(): CountryIdentityAdapter[] {
  return [...registry.values()];
}

/** Generic phone normalisation delegating to a country adapter. Unknown country: invalid with reason COUNTRY_UNSUPPORTED. */
export function normalizePhone(raw: string, countryCode: string): PhoneResult {
  const a = getCountryAdapter(countryCode);
  if (!a) return { e164: null, valid: false, reason: "COUNTRY_UNSUPPORTED" };
  return a.normalizeMobile(raw);
}

