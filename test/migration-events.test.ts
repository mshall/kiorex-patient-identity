import { describe, expect, it } from "vitest";
import {
  EGYPT_ADAPTER, EVENT_SCHEMAS, EVENT_TYPES, IdentityError, assertNoPii, buildEvent, buildExistingIndex, eventBuilders, mappingFromSuggestions,
  planImport, rowIdempotencyKey, suggestColumnMapping, validateImportRow, type EventPayloads, type EventType, type PatientRecord,
} from "../src/index.js";

const NOW = "2026-11-30T00:00:00Z";

describe("suggestColumnMapping", () => {
  const field = (h: string) => suggestColumnMapping([h])[0]!;
  it("maps Arabic and English synonyms", () => {
    const table: Array<[string, string]> = [
      ["الاسم", "name"], ["اسم المريض", "name"], ["Name", "name"], ["Patient Name", "name"], ["Full Name", "name"],
      ["Mobile", "mobile"], ["الموبايل", "mobile"], ["رقم التليفون", "mobile"], ["Phone", "mobile"], ["رقم الموبايل", "mobile"],
      ["الرقم القومي", "nationalId"], ["National ID", "nationalId"], ["NID", "nationalId"],
      ["تاريخ الميلاد", "dob"], ["DOB", "dob"], ["Date of Birth", "dob"],
      ["Gender", "sex"], ["النوع", "sex"], ["Sex", "sex"], ["الجنس", "sex"],
      ["MRN", "mrn"], ["رقم الملف", "mrn"], ["File No", "mrn"], ["File No.", "mrn"],
      ["العمر", "approxAge"], ["Age", "approxAge"], ["Passport No", "passportNo"],
      ["الاسم بالعربي", "nameAr"], ["English Name", "nameEn"],
    ];
    for (const [h, f] of table) expect(field(h).field, h).toBe(f);
  });
  it("exact synonym 0.95, contains 0.7, unknown null", () => {
    expect(field("Mobile").confidence).toBe(0.95);
    expect(field("Patient Mobile Number (primary)")).toMatchObject({ field: "mobile", confidence: 0.7, reason: "MATCH_CONTAINS" });
    expect(field("Insurance company")).toMatchObject({ field: null, confidence: 0 });
    expect(field("")).toMatchObject({ field: null });
  });
  it("is case, punctuation and Arabic-variant insensitive", () => {
    expect(field("  DATE_OF_BIRTH ").field).toBe("dob");
    expect(field("الرقم القومى").field).toBe("nationalId");
    expect(field("تاريخ الميلاد:").field).toBe("dob");
  });
  it("a duplicate target keeps the strongest header only", () => {
    const s = suggestColumnMapping(["Name", "Patient Full Name Extra", "Mobile"]);
    expect(s[0]!.field).toBe("name");
    expect(s[1]).toMatchObject({ field: null, reason: "DUPLICATE_FIELD" });
    expect(mappingFromSuggestions(s)).toEqual({ name: "Name", mobile: "Mobile" });
    expect(mappingFromSuggestions(suggestColumnMapping(["Patient Mobile Number (primary)"]), 0.9)).toEqual({});
  });
});

describe("validateImportRow", () => {
  const mapping = { name: "الاسم", mobile: "الموبايل", nationalId: "الرقم القومي", dob: "تاريخ الميلاد", sex: "النوع", mrn: "رقم الملف" };
  const row = { "الاسم": "فاطمة أحمد علي", "الموبايل": "٠١٠١٢٣٤٥٦٧٨", "الرقم القومي": "29001011234567", "تاريخ الميلاد": "01/01/1990", "النوع": "أنثى", "رقم الملف": "F-100" };
  it("normalises a clean row", () => {
    const r = validateImportRow(row, mapping, EGYPT_ADAPTER, { now: NOW });
    expect(r.errors).toEqual([]);
    expect(r.record).toEqual({ nameAr: "فاطمة أحمد علي", mobileE164: "+201012345678", nationalId: "29001011234567", nationalIdCountry: "EG", dob: "1990-01-01", sex: "female", mrn: "F-100" });
  });
  it("detects name script, English names", () => {
    expect(validateImportRow({ n: "John Smith" }, { name: "n" }, EGYPT_ADAPTER).record).toEqual({ nameEn: "John Smith" });
  });
  it("reports error codes and leaves invalid values off the record", () => {
    const r = validateImportRow({ ...row, "الموبايل": "123", "الرقم القومي": "123", "النوع": "؟", "تاريخ الميلاد": "31/02/1990" }, mapping, EGYPT_ADAPTER, { now: NOW });
    expect(r.errors).toEqual(["MOBILE_INVALID", "NID_INVALID", "DOB_INVALID", "SEX_UNRECOGNISED"]);
    expect(r.record.mobileE164).toBeUndefined();
    expect(r.record.nationalId).toBeUndefined();
    expect(r.record.dob).toBeUndefined();
    expect(r.record.sex).toBeUndefined();
  });
  it("missing name is an error", () => {
    expect(validateImportRow({ n: "  " }, { name: "n" }, EGYPT_ADAPTER).errors).toEqual(["NAME_MISSING"]);
  });
  it("dob formats, day first and warnings, future and unparseable", () => {
    const v = (d: string) => validateImportRow({ n: "أ ب", d }, { name: "n", dob: "d" }, EGYPT_ADAPTER, { now: NOW });
    expect(v("1990-01-31").record.dob).toBe("1990-01-31");
    expect(v("31/1/1990").record.dob).toBe("1990-01-31");
    expect(v("٣١-١-١٩٩٠").record.dob).toBe("1990-01-31");
    expect(v("02/03/1990")).toMatchObject({ record: { dob: "1990-03-02" }, warnings: ["DOB_DAY_FIRST_ASSUMED"] });
    expect(v("2030-01-01").errors).toEqual(["DOB_IN_FUTURE"]);
    expect(v("12/90").errors).toEqual(["DOB_UNPARSEABLE"]);
    expect(v("5/5/90").errors).toEqual(["DOB_UNPARSEABLE"]);
  });
  it("dob that contradicts the national id is an error", () => {
    const r = validateImportRow({ ...row, "تاريخ الميلاد": "02/02/1991" }, mapping, EGYPT_ADAPTER, { now: NOW });
    expect(r.errors).toEqual(["DOB_NID_MISMATCH"]);
  });
  it("sex is never guessed from the name and age never becomes a dob", () => {
    const r = validateImportRow({ n: "فاطمة أحمد", a: "٣٥" }, { name: "n", approxAge: "a" }, EGYPT_ADAPTER);
    expect(r.record).toEqual({ nameAr: "فاطمة أحمد", approxAgeYears: 35 });
    expect(r.record.dob).toBeUndefined();
    expect(r.record.sex).toBeUndefined();
    expect(validateImportRow({ n: "x y", a: "200" }, { name: "n", approxAge: "a" }, EGYPT_ADAPTER).errors).toEqual(["AGE_INVALID"]);
  });
  it("passport", () => {
    expect(validateImportRow({ n: "A B", p: "a12345678" }, { name: "n", passportNo: "p" }, EGYPT_ADAPTER).record).toMatchObject({ passportNo: "A12345678", passportCountry: "EG" });
    expect(validateImportRow({ n: "A B", p: "zz" }, { name: "n", passportNo: "p" }, EGYPT_ADAPTER).errors).toEqual(["PASSPORT_INVALID"]);
  });
  it("sex words", () => {
    const sx = (s: string) => validateImportRow({ n: "أ ب", s }, { name: "n", sex: "s" }, EGYPT_ADAPTER).record.sex;
    expect([sx("ذكر"), sx("M"), sx("Male"), sx("Female"), sx("انثى"), sx("F")]).toEqual(["male", "male", "male", "female", "female", "female"]);
  });
});

describe("rowIdempotencyKey", () => {
  const r: PatientRecord = { nameAr: "فاطمة أحمد", dob: "1990-01-01", mobileE164: "+201012345678" };
  it("is deterministic, order independent and cosmetic-name independent", () => {
    const k = rowIdempotencyKey(r);
    expect(k).toMatch(/^kxrow1:[0-9a-f]{64}$/);
    expect(rowIdempotencyKey({ mobileE164: "+201012345678", dob: "1990-01-01", nameAr: "فَاطِمَة  أحمد" })).toBe(k);
    expect(rowIdempotencyKey({ ...r, id: "x" })).toBe(k);
    expect(rowIdempotencyKey({ ...r, dob: "1990-01-02" })).not.toBe(k);
  });
});

describe("planImport", () => {
  const existing: PatientRecord[] = [
    { id: "e1", nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1990-01-01", sex: "female" },
    { id: "e2", nameAr: "كريم سامي نبيل منير", dob: "1985-05-05", mobileE164: "+201555555555", sex: "male" },
  ];
  const index = buildExistingIndex(existing);
  const rows = (rs: PatientRecord[], errors: Record<number, string[]> = {}) => rs.map((record, i) => ({ rowNumber: i + 2, record, errors: errors[i] }));
  it("classifies CREATE, already existing, possible match review, conflict, invalid, in-file duplicates", () => {
    const plan = planImport(rows([
      { nameAr: "سلمى نبيل رضا عيسى", dob: "1999-12-12" },                                                                                        // 0 CREATE
      { nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1990-01-01" },                                    // 1 exists
      { nameAr: "كريم سامي نبيل منير", dob: "1985-05-05", mobileE164: "+201555555555" },                                                              // 2 possible
      { nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1971-01-01" },                                    // 3 conflict
      { nameAr: "" },                                                                                                                                 // 4 invalid
      { nameAr: "سلمى نبيل رضا عيسى", dob: "1999-12-12" },                                                                                            // 5 identical to row 0
      { nameAr: "يوسف عمر حسن سعيد", dob: "2001-01-01", nationalId: "30101011234561", nationalIdCountry: "EG" },                                       // 6 CREATE
      { nameAr: "يوسف عمر حسن سعيد", dob: "2001-01-01", nationalId: "30101011234561", nationalIdCountry: "EG", mobileE164: "+201012345678" },         // 7 same person, extra field
    ], { 4: ["NAME_MISSING"] }), index, undefined, { now: NOW });
    expect(plan.rows.map((r) => r.action)).toEqual(["CREATE", "SKIP_ALREADY_EXISTS", "POSSIBLE_MATCH_REVIEW", "CONFLICT", "INVALID", "SKIP_DUPLICATE_IN_FILE", "CREATE", "SKIP_DUPLICATE_IN_FILE"]);
    expect(plan.rows[1]).toMatchObject({ matchedId: "e1" });
    expect(plan.rows[5]!.codes).toEqual(["IDENTICAL_ROW"]);
    expect(plan.summary).toEqual({ CREATE: 2, SKIP_DUPLICATE_IN_FILE: 2, SKIP_ALREADY_EXISTS: 1, POSSIBLE_MATCH_REVIEW: 1, CONFLICT: 1, INVALID: 1 });
  });
  it("never produces an update of clinical data", () => {
    const plan = planImport(rows(existing), index);
    for (const r of plan.rows) expect(r.action).not.toMatch(/UPDATE/);
    expect(plan.summary).not.toHaveProperty("UPDATE_CLINICAL");
  });
  it("idempotency keys are stable across runs", () => {
    const rs = rows([{ nameAr: "سلمى نبيل", dob: "1999-12-12" }]);
    expect(planImport(rs, index).rows[0]!.idempotencyKey).toBe(planImport(rs, index).rows[0]!.idempotencyKey);
  });
  it("a lookalike in the file is sent to review, not merged", () => {
    const plan = planImport(rows([
      { nameEn: "Omar Hassan Ali Samir", dob: "1980-02-02", mobileE164: "+201099999999" },
      { nameEn: "Omar Hasan Aly Sameer", dob: "1980-02-02", mobileE164: "+201099999999" },
    ]), () => []);
    expect(plan.rows.map((r) => r.action)).toEqual(["CREATE", "POSSIBLE_MATCH_REVIEW"]);
  });
  it("an empty file and an empty index", () => {
    expect(planImport([], () => []).rows).toEqual([]);
  });
});

describe("events", () => {
  const env = { eventId: "evt-0001", occurredAt: "2026-11-30T10:00:00Z", tenantId: "tenant-a", correlationId: "corr-1" };
  const payloads: { [K in EventType]: EventPayloads[K] } = {
    PatientRegistrationStarted: { registrationId: "reg-1", branchId: "br-1", channel: "QR_SELF" },
    PatientRegistrationCompleted: { registrationId: "reg-1", patientId: "pat-1", level: "L2", channel: "QR_SELF" },
    PatientRegistrationFailed: { registrationId: "reg-1", reasonCode: "NID_INVALID" },
    PatientIdentityCreated: { patientId: "pat-1", identityLevel: "L2" },
    PatientIdentityVerified: { patientId: "pat-1", method: "OTP_MOBILE", identityLevel: "L3" },
    PatientIdentityMatched: { patientId: "pat-1", candidatePatientId: "pat-2", outcome: "POSSIBLE_MATCH", score: 0.74 },
    PatientIdentityConflictDetected: { patientId: "pat-1", otherPatientId: "pat-2", conflictCodes: ["DOB_DISAGREE"] },
    PatientProfileUpdated: { patientId: "pat-1", changedFields: ["address", "mobile"] },
    PatientRecordLinked: { patientId: "pat-1", linkedRecordType: "LAB_ORDER", linkedRecordId: "lab-9" },
    PatientIdentityMerged: { survivorPatientId: "pat-1", mergedPatientId: "pat-2", mergeId: "mrg-1" },
    PatientConsentGranted: { patientId: "pat-1", consentId: "cons-1", purposeCode: "TREATMENT", scopeCode: "SHARE_ACROSS_TENANTS" },
    PatientConsentRevoked: { patientId: "pat-1", consentId: "cons-1", purposeCode: "TREATMENT" },
    PatientRelationshipCreated: { patientId: "pat-1", relatedPersonId: "per-1", relationshipType: "PARENT" },
    PatientMigrationCompleted: { migrationId: "mig-1", created: 100, skipped: 5, review: 3, conflicts: 1, invalid: 2 },
    HealthPassportRedeemed: { subjectRef: "subj-1", jti: "3f2b8d3e-aaaa-4bbb-8ccc-0123456789ab", purpose: "CHECK_IN", providerTenantId: "tenant-b" },
  };
  it("covers every required event type", () => {
    expect(EVENT_TYPES.sort()).toEqual([
      "HealthPassportRedeemed", "PatientConsentGranted", "PatientConsentRevoked", "PatientIdentityConflictDetected", "PatientIdentityCreated",
      "PatientIdentityMatched", "PatientIdentityMerged", "PatientIdentityVerified", "PatientMigrationCompleted", "PatientProfileUpdated",
      "PatientRecordLinked", "PatientRegistrationCompleted", "PatientRegistrationFailed", "PatientRegistrationStarted", "PatientRelationshipCreated",
    ].sort());
    expect(Object.keys(payloads).sort()).toEqual([...EVENT_TYPES].sort());
  });
  it.each(Object.keys(payloads) as EventType[])("%s builder: envelope, version 1, schema, no PII", (type) => {
    const e = (eventBuilders[type] as unknown as (a: typeof env, b: unknown) => Record<string, unknown>)(env, payloads[type]);
    expect(e).toMatchObject({ eventType: type, eventVersion: 1, eventId: "evt-0001", occurredAt: env.occurredAt, tenantId: "tenant-a", correlationId: "corr-1" });
    expect(Object.keys(e).sort()).toEqual([...EVENT_SCHEMAS[type].required].sort());
    expect(() => assertNoPii(e)).not.toThrow();
    // adding a PII value or an unknown field to any event is refused
    expect(() => buildEvent(type, env, { ...(payloads[type] as object), extra: "x" } as never)).toThrow(IdentityError);
    expect(() => buildEvent(type, { ...env, correlationId: "01012345678" }, payloads[type] as never)).toThrow(IdentityError);
    expect(() => buildEvent(type, { ...env, tenantId: "أحمد" }, payloads[type] as never)).toThrow(IdentityError);
    expect(() => buildEvent(type, { ...env, eventId: "a@b.com" }, payloads[type] as never)).toThrow(IdentityError);
  });
  it("rejects missing or wrongly typed fields and bad timestamps", () => {
    expect(() => buildEvent("PatientIdentityCreated", env, { patientId: "p" } as never)).toThrow(IdentityError);
    expect(() => buildEvent("PatientIdentityMatched", env, { ...payloads.PatientIdentityMatched, score: "0.7" } as never)).toThrow(IdentityError);
    expect(() => buildEvent("PatientProfileUpdated", env, { patientId: "p", changedFields: "x" } as never)).toThrow(IdentityError);
    expect(() => buildEvent("PatientIdentityCreated", { ...env, occurredAt: "yesterday" }, payloads.PatientIdentityCreated)).toThrow(IdentityError);
    expect(() => buildEvent("Nope" as never, env, {} as never)).toThrow(IdentityError);
  });
});

describe("assertNoPii", () => {
  const bad = (v: unknown, code: string) => { try { assertNoPii(v); throw new Error("did not throw"); } catch (e) { expect((e as IdentityError).code).toBe(code); } };
  it("detects national ids, phones, Arabic, e-mail in any form", () => {
    bad({ a: "29001011234567" }, "PII_VALUE");
    bad({ a: "٢٩٠٠١٠١١٢٣٤٥٦٧" }, "PII_VALUE");
    bad({ a: "id 29001011234567 end" }, "PII_VALUE");
    bad({ a: "01012345678" }, "PII_VALUE");
    bad({ a: "+201012345678" }, "PII_VALUE");
    bad({ a: "0020 101 2345678" }, "PII_VALUE");
    bad({ a: "010-1234-5678" }, "PII_VALUE");
    bad({ a: "٠١٠١٢٣٤٥٦٧٨" }, "PII_VALUE");
    bad({ a: 29001011234567 }, "PII_VALUE");
    bad({ a: { b: ["x", "فاطمة"] } }, "PII_VALUE");
    bad({ a: "someone@example.com" }, "PII_VALUE");
    bad(["01112345678"], "PII_VALUE");
  });
  it("detects forbidden key names", () => {
    for (const k of ["name", "nameAr", "mobile", "phone", "nationalId", "dob", "email", "address", "birthDate"]) bad({ [k]: "x" }, "PII_KEY");
    bad({ nested: { Name: "x" } }, "PII_KEY");
  });
  it("lets opaque ids, codes and UUIDs through, including all digit looking segments", () => {
    expect(() => assertNoPii({ id: "3f2b8d3e-1111-4222-8333-201012345678", c: "NID_INVALID", n: 12, s: 0.93, a: ["L2"], u: "01HZX3J9K0M2P4Q6R8T0V2W4Y6", t: "2026-11-30T10:00:00Z" })).not.toThrow();
  });
  it("never puts the offending value in the error", () => {
    try { assertNoPii({ x: "29001011234567" }); } catch (e) { expect(String(e)).not.toContain("2900101"); expect(JSON.stringify((e as { paths: string[] }).paths)).not.toContain("2900101"); }
  });
});
