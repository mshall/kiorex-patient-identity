import { describe, expect, it } from "vitest";
import {
  EGYPT_ADAPTER, EG_ADDRESS_GOVERNORATES, EG_GOVERNORATES, IdentityError, SAUDI_ADAPTER, UAE_ADAPTER, decodeEgyptianNationalId,
  getCountryAdapter, normalizeEgyptianMobile, normalizePhone, registerCountryAdapter, validateEgyptianPassport, type CountryIdentityAdapter,
} from "../src/index.js";

const NOW = "2026-11-30T10:00:00Z";
// Synthetic numbers only. 2|900101|12|3456|7 : born 1990-01-01, Dakahlia, digit 13 = 6 (even = female)
const NID_F = "29001011234567";
// 3|050229|01|1235|0 : 2005-02-29 does not exist; use 3|040229|01|1235|0 (2004 leap year), digit 13 = 5 (odd = male)
const NID_M = "30402290112350";

describe("normalizeEgyptianMobile", () => {
  const ok = (raw: string) => expect(normalizeEgyptianMobile(raw)).toEqual({ e164: "+201012345678", valid: true, reason: null });
  it("accepts every common shape", () => {
    ok("01012345678");
    ok("+201012345678");
    ok("00201012345678");
    ok("201012345678");
    ok("1012345678");
    ok("010 1234 5678");
    ok("010-1234-5678");
    ok("(010) 1234.5678");
    ok("+20 10 1234 5678");
  });
  it("accepts Arabic and Persian digits", () => {
    ok("٠١٠١٢٣٤٥٦٧٨");
    ok("+٢٠١٠١٢٣٤٥٦٧٨");
    ok("۰۱۰۱۲۳۴۵۶۷۸");
    ok("٠١٠ ١٢٣٤-٥٦٧٨");
  });
  it("accepts prefixes 010 011 012 015", () => {
    for (const p of ["10", "11", "12", "15"]) expect(normalizeEgyptianMobile(`0${p}12345678`).e164).toBe(`+20${p}12345678`);
  });
  it("rejects bad prefix, length, landline, foreign, empty without repairing", () => {
    expect(normalizeEgyptianMobile("01312345678")).toEqual({ e164: null, valid: false, reason: "BAD_PREFIX" });
    expect(normalizeEgyptianMobile("0101234567")).toMatchObject({ valid: false, reason: "BAD_LENGTH" });
    expect(normalizeEgyptianMobile("010123456789")).toMatchObject({ valid: false, reason: "BAD_LENGTH" });
    expect(normalizeEgyptianMobile("0225551234")).toMatchObject({ valid: false });
    expect(normalizeEgyptianMobile("+971501234567")).toMatchObject({ valid: false, reason: "NOT_EGYPTIAN_COUNTRY" });
    expect(normalizeEgyptianMobile("00971501234567")).toMatchObject({ valid: false, reason: "NOT_EGYPTIAN_COUNTRY" });
    expect(normalizeEgyptianMobile("")).toMatchObject({ valid: false, reason: "EMPTY" });
    expect(normalizeEgyptianMobile("abc")).toMatchObject({ valid: false, reason: "EMPTY" });
    expect(normalizeEgyptianMobile("2012345678")).toMatchObject({ valid: false, reason: "NOT_MOBILE" });
  });
  it("never puts the input in the result", () => {
    expect(JSON.stringify(normalizeEgyptianMobile("01312345678"))).not.toContain("1312345678");
  });
});

describe("normalizePhone / registry", () => {
  it("delegates to the country adapter", () => {
    expect(normalizePhone("01112345678", "EG").e164).toBe("+201112345678");
    expect(normalizePhone("0512345678", "SA").e164).toBe("+966512345678");
    expect(normalizePhone("0501234567", "AE").e164).toBe("+971501234567");
    expect(normalizePhone("+966512345678", "SA").valid).toBe(true);
    expect(normalizePhone("+971512345678", "SA")).toMatchObject({ valid: false, reason: "NOT_SAME_COUNTRY" });
    expect(normalizePhone("123", "SA")).toMatchObject({ valid: false });
    expect(normalizePhone("0123", "ZZ")).toEqual({ e164: null, valid: false, reason: "COUNTRY_UNSUPPORTED" });
  });
  it("getCountryAdapter is case insensitive and returns undefined for unknown", () => {
    expect(getCountryAdapter("eg")).toBe(EGYPT_ADAPTER);
    expect(getCountryAdapter("XX")).toBeUndefined();
    expect(getCountryAdapter(undefined)).toBeUndefined();
  });
  it("registerCountryAdapter adds a country", () => {
    const jo: CountryIdentityAdapter = { ...SAUDI_ADAPTER, country: "JO", callingCode: "+962" };
    registerCountryAdapter(jo);
    expect(getCountryAdapter("JO")).toBe(jo);
    expect(() => registerCountryAdapter({ ...jo, country: "jordan" })).toThrow(IdentityError);
  });
});

describe("Egyptian National ID", () => {
  it("decodes a valid number", () => {
    const r = decodeEgyptianNationalId(NID_F, { now: NOW });
    expect(r).toMatchObject({ valid: true, errors: [], birthDate: "1990-01-01", sex: "female", checkDigitVerified: false, futureDateChecked: true });
    expect(r.governorate).toEqual({ code: "12", nameEn: "Dakahlia", nameAr: "الدقهلية" });
  });
  it("digit 13 odd = male, even = female, century 3 = 2000s, leap day", () => {
    const m = decodeEgyptianNationalId(NID_M, { now: NOW });
    expect(m).toMatchObject({ valid: true, birthDate: "2004-02-29", sex: "male" });
    expect(m.governorate?.nameEn).toBe("Cairo");
  });
  it("never claims the check digit is verified", () => {
    for (const v of [NID_F, NID_M, "bad"]) expect(decodeEgyptianNationalId(v, { now: NOW }).checkDigitVerified).toBe(false);
    // changing only the last digit changes nothing: it is not verified
    expect(decodeEgyptianNationalId("29001011234560", { now: NOW }).valid).toBe(true);
    expect(decodeEgyptianNationalId("29001011234569", { now: NOW }).valid).toBe(true);
  });
  it("accepts Arabic digits, spaces and dashes", () => {
    expect(decodeEgyptianNationalId("٢٩٠٠١٠١١٢٣٤٥٦٧", { now: NOW }).valid).toBe(true);
    expect(decodeEgyptianNationalId("2 900101 12 3456 7", { now: NOW }).valid).toBe(true);
    expect(decodeEgyptianNationalId("2900101-1234567", { now: NOW }).valid).toBe(true);
  });
  it("rejects structural problems with codes", () => {
    expect(decodeEgyptianNationalId("2900101123456", { now: NOW }).errors).toEqual(["NID_NOT_14_DIGITS"]);
    expect(decodeEgyptianNationalId("290010112345678", { now: NOW }).errors).toEqual(["NID_NOT_14_DIGITS"]);
    expect(decodeEgyptianNationalId("2900101123456a", { now: NOW }).errors).toEqual(["NID_NON_DIGIT"]);
    expect(decodeEgyptianNationalId("19001011234567", { now: NOW }).errors).toContain("NID_CENTURY_INVALID");
    expect(decodeEgyptianNationalId("49001011234567", { now: NOW }).errors).toContain("NID_CENTURY_INVALID");
    expect(decodeEgyptianNationalId("29002301234567", { now: NOW }).errors).toContain("NID_DATE_INVALID"); // 30 Feb
    expect(decodeEgyptianNationalId("29013321234567", { now: NOW }).errors).toContain("NID_DATE_INVALID"); // month 13
    expect(decodeEgyptianNationalId("30502290112350", { now: NOW }).errors).toContain("NID_DATE_INVALID"); // 29 Feb 2005
    expect(decodeEgyptianNationalId("29001019912345", { now: NOW }).errors).toContain("NID_GOVERNORATE_UNKNOWN");
    expect(decodeEgyptianNationalId("29001010012345", { now: NOW }).errors).toContain("NID_GOVERNORATE_UNKNOWN");
  });
  it("rejects a birth date in the future and skips the check without a clock", () => {
    const future = "32701011234567"; // 2027-01-01
    expect(decodeEgyptianNationalId(future, { now: NOW }).errors).toEqual(["NID_DATE_IN_FUTURE"]);
    expect(decodeEgyptianNationalId(future, { now: NOW }).birthDate).toBeNull();
    const noClock = decodeEgyptianNationalId(future);
    expect(noClock.valid).toBe(true);
    expect(noClock.futureDateChecked).toBe(false);
    // today is allowed
    expect(decodeEgyptianNationalId("32611301234567", { now: NOW }).valid).toBe(true);
    expect(decodeEgyptianNationalId("32612011234567", { now: NOW }).errors).toContain("NID_DATE_IN_FUTURE");
  });
  it("errors never contain the value", () => {
    const r = decodeEgyptianNationalId("19001011234567", { now: NOW });
    expect(JSON.stringify(r)).not.toContain("1234567");
  });
  it("accepts governorate 88 (born abroad) and every listed code", () => {
    expect(decodeEgyptianNationalId("29001018812345", { now: NOW }).governorate?.nameEn).toBe("Born abroad");
    for (const g of EG_GOVERNORATES) expect(decodeEgyptianNationalId(`2900101${g.code}34567`, { now: NOW }).governorate?.code).toBe(g.code);
  });
});

describe("governorates", () => {
  it("has the official list in English and Arabic", () => {
    expect(EG_GOVERNORATES.map((g) => g.code)).toEqual(["01", "02", "03", "04", "11", "12", "13", "14", "15", "16", "17", "18", "19", "21", "22", "23", "24", "25", "26", "27", "28", "29", "31", "32", "33", "34", "35", "88"]);
    expect(EG_GOVERNORATES.every((g) => g.nameEn && /[ء-ي]/.test(g.nameAr))).toBe(true);
    expect(EG_GOVERNORATES.find((g) => g.code === "21")?.nameEn).toBe("Giza");
    expect(EG_GOVERNORATES.find((g) => g.code === "88")?.nameEn).toBe("Born abroad");
  });
  it("address picker list excludes born abroad", () => {
    expect(EG_ADDRESS_GOVERNORATES).toHaveLength(27);
    expect(EG_ADDRESS_GOVERNORATES.some((g) => g.code === "88")).toBe(false);
    expect(EGYPT_ADAPTER.addressSchema.governorates).toHaveLength(27);
  });
});

describe("Egyptian adapter", () => {
  it("is complete, majority 18, name order", () => {
    expect(EGYPT_ADAPTER.status).toBe("complete");
    expect(EGYPT_ADAPTER.ageOfMajority).toBe(18);
    expect(EGYPT_ADAPTER.nameOrder).toEqual(["given", "father", "grandfather", "family"]);
    expect(EGYPT_ADAPTER.documentTypes.map((d) => d.code)).toEqual(["NATIONAL_ID", "PASSPORT"]);
  });
  it("validateDocument", () => {
    expect(EGYPT_ADAPTER.validateDocument("NATIONAL_ID", NID_F, { now: NOW })).toEqual({ valid: true, errors: [], normalized: NID_F });
    expect(EGYPT_ADAPTER.validateDocument("NATIONAL_ID", "123", { now: NOW })).toMatchObject({ valid: false, normalized: null });
    expect(EGYPT_ADAPTER.validateDocument("DRIVING", "x")).toEqual({ valid: false, errors: ["DOCUMENT_TYPE_UNKNOWN"], normalized: null });
  });
  it("passport format is loose: letter plus 8 digits", () => {
    expect(validateEgyptianPassport("A12345678")).toEqual({ valid: true, errors: [], normalized: "A12345678" });
    expect(validateEgyptianPassport(" a 1234 5678 ").valid).toBe(true);
    expect(validateEgyptianPassport("12345678").errors).toEqual(["PASSPORT_FORMAT_INVALID"]);
    expect(validateEgyptianPassport("AB1234567").valid).toBe(false);
    expect(validateEgyptianPassport("A1234567").valid).toBe(false);
  });
  it("patients without any identifier need no adapter call", () => {
    // all identifiers are optional: the adapter only validates what is supplied
    expect(EGYPT_ADAPTER.normalizeMobile("").valid).toBe(false);
  });
});

describe("scaffold adapters", () => {
  it("are marked scaffold and only check length", () => {
    expect(SAUDI_ADAPTER.status).toBe("scaffold");
    expect(UAE_ADAPTER.status).toBe("scaffold");
    expect(SAUDI_ADAPTER.decodeNationalId).toBeUndefined();
    expect(SAUDI_ADAPTER.validateDocument("NATIONAL_ID", "1234567890").valid).toBe(true);
    expect(SAUDI_ADAPTER.validateDocument("NATIONAL_ID", "123456789").errors).toEqual(["NATIONAL_ID_LENGTH_INVALID"]);
    expect(SAUDI_ADAPTER.validateDocument("IQAMA", "2234567890").valid).toBe(true);
    expect(SAUDI_ADAPTER.validateDocument("PASSPORT", "A1234567").valid).toBe(true);
    expect(UAE_ADAPTER.validateDocument("EMIRATES_ID", "784199012345671").valid).toBe(true);
    expect(UAE_ADAPTER.validateDocument("EMIRATES_ID", "7841990123456").valid).toBe(false);
    expect(UAE_ADAPTER.documentTypes.map((d) => d.code)).toEqual(["EMIRATES_ID", "PASSPORT"]);
    expect(UAE_ADAPTER.validateDocument("NOPE", "1").errors).toEqual(["DOCUMENT_TYPE_UNKNOWN"]);
  });
});
