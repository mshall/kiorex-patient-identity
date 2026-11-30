import { describe, expect, it } from "vitest";
import {
  DEFAULT_MATCH_POLICY, FHIR_MATCH_GRADE_URL, jaro, jaroWinkler, matchGrade, matchRecords, matchToFhirBundle, matchToFhirParameters,
  rankCandidates, toFhirPatient, tokenSetJaroWinkler, hasSufficientInfo, type PatientRecord,
} from "../src/index.js";

// Synthetic people only.
const base: PatientRecord = {
  id: "p1", nationalId: "29001011234567", nationalIdCountry: "EG", mobileE164: "+201012345678", dob: "1990-01-01", sex: "female",
  nameAr: "فاطمة أحمد علي حسن", nameEn: "Fatma Ahmed Ali Hassan",
};
const withName = (r: PatientRecord, nameAr: string, nameEn?: string): PatientRecord => ({ ...r, nameAr, nameEn });

describe("Jaro-Winkler", () => {
  it("known reference values", () => {
    expect(jaro("MARTHA", "MARHTA")).toBeCloseTo(0.9444, 3);
    expect(jaroWinkler("MARTHA", "MARHTA")).toBeCloseTo(0.9611, 3);
    expect(jaroWinkler("DWAYNE", "DUANE")).toBeCloseTo(0.84, 2);
    expect(jaroWinkler("DIXON", "DICKSONX")).toBeCloseTo(0.8133, 3);
  });
  it("identity, disjoint and empty", () => {
    expect(jaroWinkler("abc", "abc")).toBe(1);
    expect(jaroWinkler("abc", "xyz")).toBe(0);
    expect(jaroWinkler("", "abc")).toBe(0);
    expect(jaroWinkler("", "")).toBe(1);
  });
  it("token set ignores order and penalises extra tokens", () => {
    expect(tokenSetJaroWinkler(["a", "b", "c"].map((x) => x + "bcde"), ["c", "a", "b"].map((x) => x + "bcde"))).toBe(1);
    const full = tokenSetJaroWinkler(["ahmed", "mohamed", "ali"], ["ahmed", "mohamed", "ali"]);
    const extra = tokenSetJaroWinkler(["ahmed", "mohamed", "ali"], ["ahmed", "mohamed", "ali", "hassan"]);
    expect(full).toBe(1);
    expect(extra).toBeLessThan(1);
    expect(extra).toBeGreaterThan(0.8);
    expect(tokenSetJaroWinkler([], ["a"])).toBe(0);
  });
  it("a token can match only once", () => {
    expect(tokenSetJaroWinkler(["ahmed", "ahmed"], ["ahmed", "zzzzz"])).toBeLessThan(0.6);
  });
});

describe("strong identifier rules", () => {
  it("same national id and country with agreeing dob and name is VERIFIED_EXISTING", () => {
    const r = matchRecords({ ...base, id: undefined }, base);
    expect(r.outcome).toBe("VERIFIED_EXISTING");
    expect(r.score).toBeGreaterThanOrEqual(0.9);
    expect(r.candidateId).toBe("p1");
    expect(r.reasons.find((x) => x.attribute === "nationalId")?.result).toBe("agree");
  });
  it("agreeing name only (no dob on either side) still verifies, agreeing dob only too", () => {
    const q: PatientRecord = { nationalId: base.nationalId, nationalIdCountry: "EG", nameAr: base.nameAr };
    expect(matchRecords(q, base).outcome).toBe("VERIFIED_EXISTING");
    const q2: PatientRecord = { nationalId: base.nationalId, nationalIdCountry: "EG", dob: base.dob };
    expect(matchRecords(q2, base).outcome).toBe("VERIFIED_EXISTING");
  });
  it("name variants (typo, alef forms, transliteration) still verify", () => {
    const q: PatientRecord = { nationalId: base.nationalId, nationalIdCountry: "EG", nameEn: "Fatma Ahmad Aly Hasan" };
    expect(matchRecords(q, base).outcome).toBe("VERIFIED_EXISTING");
    const q2: PatientRecord = { nationalId: base.nationalId, nationalIdCountry: "EG", nameAr: "فَاطِمَه أَحْمَد عَلِى حَسَن" };
    expect(matchRecords(q2, base).outcome).toBe("VERIFIED_EXISTING");
  });
  it("same national id with only the id and nothing to corroborate is POSSIBLE_MATCH, not verified", () => {
    const q: PatientRecord = { nationalId: base.nationalId, nationalIdCountry: "EG" };
    expect(matchRecords(q, base).outcome).toBe("POSSIBLE_MATCH");
  });
  it("same national id but a different country or no country is not a match on the id", () => {
    const a = matchRecords({ ...base, nationalIdCountry: "SA" }, base);
    expect(a.reasons.find((x) => x.attribute === "nationalId")?.result).toBe("missing");
    expect(a.outcome).not.toBe("VERIFIED_EXISTING");
    const b = matchRecords({ ...base, nationalIdCountry: undefined }, base);
    expect(b.outcome).not.toBe("VERIFIED_EXISTING");
  });
  it("same national id with conflicting dob is CONFLICT", () => {
    expect(matchRecords({ ...base, dob: "1991-05-05" }, base).outcome).toBe("CONFLICT");
  });
  it("same national id with conflicting sex is CONFLICT", () => {
    expect(matchRecords({ ...base, sex: "male" }, base).outcome).toBe("CONFLICT");
  });
  it("same national id with a strongly different name is CONFLICT", () => {
    const q = withName(base, "كريم سامي نبيل منير", "Karim Sami Nabil Mounir");
    expect(matchRecords(q, base).outcome).toBe("CONFLICT");
  });
  it("transposed day and month is partial, not a conflict", () => {
    const q = { ...base, dob: "1990-01-01" };
    const c = { ...base, dob: "1990-01-01" };
    expect(matchRecords(q, c).outcome).toBe("VERIFIED_EXISTING");
    const q2 = { ...base, dob: "1990-03-02" };
    const c2 = { ...base, dob: "1990-02-03" };
    const r = matchRecords(q2, c2);
    expect(r.reasons.find((x) => x.attribute === "dob")?.result).toBe("partial");
    expect(r.outcome).toBe("VERIFIED_EXISTING"); // name agrees
  });
  it("different national ids with different people are NO_MATCH", () => {
    const other: PatientRecord = { id: "p2", nationalId: "29505051234568", nationalIdCountry: "EG", nameAr: "كريم سامي نبيل منير", dob: "1995-05-05", sex: "male" };
    expect(matchRecords(base, other).outcome).toBe("NO_MATCH");
  });
  it("different national ids with identical demographics is CONFLICT (a human must look)", () => {
    const dup: PatientRecord = { ...base, id: "p9", nationalId: "29001011234577" };
    expect(matchRecords(base, dup).outcome).toBe("CONFLICT");
  });
  it("same external id (system and value) is strong", () => {
    const a: PatientRecord = { externalIds: [{ system: "hospital-x", value: "H-77" }], nameEn: "Omar Hassan Ali", dob: "1980-02-02" };
    const b: PatientRecord = { id: "b", externalIds: [{ system: "hospital-x", value: "H-77" }], nameEn: "Omar Hassan Ali", dob: "1980-02-02" };
    expect(matchRecords(a, b).outcome).toBe("VERIFIED_EXISTING");
    const c: PatientRecord = { id: "c", externalIds: [{ system: "hospital-x", value: "H-78" }], nameEn: "Omar Hassan Ali", dob: "1980-02-02" };
    expect(matchRecords(a, c).outcome).toBe("CONFLICT");
    const d: PatientRecord = { id: "d", externalIds: [{ system: "other", value: "H-77" }], nameEn: "Omar Hassan Ali", dob: "1980-02-02" };
    expect(matchRecords(a, d).outcome).not.toBe("VERIFIED_EXISTING");
  });
  it("same passport and country with agreeing dob and name verifies; a renewed passport is not a conflict", () => {
    const a: PatientRecord = { passportNo: "A12345678", passportCountry: "EG", nameEn: "Salma Nabil Samir", dob: "1985-03-03" };
    const b: PatientRecord = { ...a, id: "b" };
    expect(matchRecords(a, b).outcome).toBe("VERIFIED_EXISTING");
    const renewed: PatientRecord = { ...a, id: "c", passportNo: "B87654321" };
    expect(matchRecords(a, renewed).outcome).toBe("POSSIBLE_MATCH");
  });
});

describe("never VERIFIED_EXISTING from name, dob or phone", () => {
  const person: PatientRecord = { id: "x", nameAr: "أحمد محمد علي حسن", nameEn: "Ahmed Mohamed Ali Hassan", dob: "1985-06-06", mobileE164: "+201001112223", mobileVerified: true, sex: "male" };
  it("identical name, dob, phone, sex without any id", () => {
    const r = matchRecords({ ...person, id: undefined }, person);
    expect(r.outcome).not.toBe("VERIFIED_EXISTING");
    expect(r.outcome).toBe("POSSIBLE_MATCH");
    expect(r.score).toBeLessThanOrEqual(DEFAULT_MATCH_POLICY.maxScoreWithoutStrongIdentifier);
  });
  it("every combination of name, dob, phone", () => {
    const combos: Array<(keyof PatientRecord)[]> = [["nameAr"], ["nameEn", "nameAr"], ["dob"], ["mobileE164"], ["nameAr", "dob"], ["nameAr", "mobileE164"], ["dob", "mobileE164"], ["nameAr", "nameEn", "dob", "mobileE164", "sex", "mobileVerified"]];
    for (const keys of combos) {
      const q: PatientRecord = {};
      for (const k of keys) (q as Record<string, unknown>)[k] = person[k];
      const r = matchRecords(q, person);
      expect(r.outcome, keys.join("+")).not.toBe("VERIFIED_EXISTING");
      expect(r.score).toBeLessThanOrEqual(0.89);
    }
  });
  it("even with a verified shared mobile and MRN weights", () => {
    const heavy = { ...DEFAULT_MATCH_POLICY, weights: { ...DEFAULT_MATCH_POLICY.weights, mobile: 5, name: 5, dob: 5 } };
    expect(matchRecords({ ...person, id: undefined }, person, heavy).outcome).not.toBe("VERIFIED_EXISTING");
  });
  it("mother and child sharing a phone do not match", () => {
    const mother: PatientRecord = { id: "mother", nameAr: "منى إبراهيم سعيد عمر", dob: "1988-04-10", sex: "female", mobileE164: "+201112223334", mobileVerified: true };
    const child: PatientRecord = { id: "child", nameAr: "يوسف كريم محمد سعيد", dob: "2016-09-01", sex: "male", mobileE164: "+201112223334", mobileVerified: true };
    const r = matchRecords(child, mother);
    expect(r.outcome).toBe("NO_MATCH");
    expect(r.reasons.find((x) => x.attribute === "mobile")?.result).toBe("agree");
    expect(r.reasons.find((x) => x.attribute === "dob")?.result).toBe("disagree");
  });
  it("twins sharing dob, phone and surname are at most POSSIBLE_MATCH", () => {
    const t1: PatientRecord = { id: "t1", nameAr: "آدم كريم محمد سعيد", nameEn: "Adam Karim Mohamed Saeed", dob: "2019-03-03", sex: "male", mobileE164: "+201112223334" };
    const t2: PatientRecord = { id: "t2", nameAr: "ياسين كريم محمد سعيد", nameEn: "Yassin Karim Mohamed Saeed", dob: "2019-03-03", sex: "male", mobileE164: "+201112223334" };
    const r = matchRecords(t1, t2);
    expect(["POSSIBLE_MATCH", "NO_MATCH"]).toContain(r.outcome);
    expect(r.outcome).not.toBe("VERIFIED_EXISTING");
    expect(r.reasons.find((x) => x.attribute === "name")?.result).not.toBe("agree");
    expect(r.score).toBeLessThanOrEqual(DEFAULT_MATCH_POLICY.maxScoreOnGivenNameMismatch);
    // the same twin on both sides still ranks first
    const ranked = rankCandidates({ ...t1, id: undefined }, [t2, t1]);
    expect(ranked[0]!.candidateId).toBe("t1");
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });
  it("twins with different national ids are NO_MATCH", () => {
    const a: PatientRecord = { id: "a", nationalId: "30301011234561", nationalIdCountry: "EG", nameEn: "Adam Karim Mohamed Saeed", dob: "2003-01-01" };
    const b: PatientRecord = { id: "b", nationalId: "30301011234572", nationalIdCountry: "EG", nameEn: "Yassin Karim Mohamed Saeed", dob: "2003-01-01" };
    expect(matchRecords(a, b).outcome).toBe("NO_MATCH");
  });
});

describe("insufficient information", () => {
  it("a query with only a name is INSUFFICIENT_INFO", () => {
    expect(matchRecords({ nameAr: "أحمد محمد علي" }, base).outcome).toBe("INSUFFICIENT_INFO");
    expect(matchRecords({ nameEn: "Ahmed Mohamed" }, base).outcome).toBe("INSUFFICIENT_INFO");
  });
  it("only dob, only phone, name plus sex or age are insufficient", () => {
    expect(hasSufficientInfo({ dob: "1990-01-01" })).toBe(false);
    expect(hasSufficientInfo({ mobileE164: "+201012345678" })).toBe(false);
    expect(hasSufficientInfo({ nameAr: "أحمد", sex: "male", approxAgeYears: 30 })).toBe(false);
    expect(hasSufficientInfo({})).toBe(false);
  });
  it("name plus dob, name plus phone, any strong id or mrn are enough", () => {
    expect(hasSufficientInfo({ nameAr: "أحمد", dob: "1990-01-01" })).toBe(true);
    expect(hasSufficientInfo({ nameAr: "أحمد", mobileE164: "+201012345678" })).toBe(true);
    expect(hasSufficientInfo({ nationalId: "29001011234567", nationalIdCountry: "EG" })).toBe(true);
    expect(hasSufficientInfo({ mrn: "M-1" })).toBe(true);
    expect(hasSufficientInfo({ externalIds: [{ system: "s", value: "v" }] })).toBe(true);
    expect(hasSufficientInfo({ nationalId: "29001011234567" })).toBe(false);
  });
  it("rankCandidates marks every result INSUFFICIENT_INFO", () => {
    const r = rankCandidates({ nameAr: "أحمد" }, [base, { ...base, id: "p2" }]);
    expect(r.every((x) => x.outcome === "INSUFFICIENT_INFO")).toBe(true);
  });
});

describe("probabilistic scoring and explainability", () => {
  const cand: PatientRecord = { id: "c1", nameAr: "أحمد محمد علي حسن", nameEn: "Ahmed Mohamed Ali Hassan", dob: "1985-06-06", sex: "male", mobileE164: "+201001112223" };
  it("a likely duplicate without ids is POSSIBLE_MATCH with reasons", () => {
    const q: PatientRecord = { nameEn: "Ahmad Mohammed Aly Hasan", dob: "1985-06-06", mobileE164: "+201001112223", sex: "male" };
    const r = matchRecords(q, cand);
    expect(r.outcome).toBe("POSSIBLE_MATCH");
    expect(r.score).toBeGreaterThanOrEqual(0.6);
    const attrs = r.reasons.map((x) => x.attribute);
    for (const a of ["nationalId", "passport", "externalId", "mrn", "name", "dob", "sex", "mobile"]) expect(attrs).toContain(a);
    expect(r.reasons.find((x) => x.attribute === "name")?.similarity).toBeGreaterThan(0.9);
  });
  it("reasons never carry patient values", () => {
    const r = matchRecords({ ...cand, id: undefined }, cand);
    const text = JSON.stringify(r);
    for (const v of ["1985-06-06", "+201001112223", "Ahmed", "أحمد"]) expect(text).not.toContain(v);
  });
  it("different person is NO_MATCH", () => {
    const q: PatientRecord = { nameAr: "سلمى نبيل رضا عيسى", dob: "1999-12-12", mobileE164: "+201555555555", sex: "female" };
    expect(matchRecords(q, cand).outcome).toBe("NO_MATCH");
  });
  it("Arabic query matches a Latin-only candidate through the skeleton, and the reverse", () => {
    const latinOnly: PatientRecord = { id: "l", nameEn: "Ahmed Mohamed Ali Hassan", dob: "1985-06-06" };
    const r = matchRecords({ nameAr: "أحمد محمد علي حسن", dob: "1985-06-06" }, latinOnly);
    expect(r.outcome).toBe("POSSIBLE_MATCH");
    const r2 = matchRecords({ nameEn: "Ahmed Mohamed Ali Hassan", dob: "1985-06-06" }, { id: "a", nameAr: "أحمد محمد علي حسن", dob: "1985-06-06" });
    expect(r2.outcome).toBe("POSSIBLE_MATCH");
  });
  it("previous (maiden) names are used and never raise the result above an exact current name", () => {
    const married: PatientRecord = { id: "m", nameAr: "منى سعيد عمر حسن", previousNames: ["منى إبراهيم سعيد عمر"], dob: "1988-04-10" };
    const r = matchRecords({ nameAr: "منى إبراهيم سعيد عمر", dob: "1988-04-10" }, married);
    expect(r.outcome).toBe("POSSIBLE_MATCH");
  });
  it("missing name on the candidate caps the score below probable", () => {
    const r = matchRecords({ nameAr: "أحمد محمد", dob: "1985-06-06", mobileE164: "+201001112223" }, { id: "n", dob: "1985-06-06", mobileE164: "+201001112223" });
    expect(r.score).toBeLessThanOrEqual(DEFAULT_MATCH_POLICY.maxScoreWithoutName);
  });
  it("approximate age is compared separately and never becomes a date of birth", () => {
    const q: PatientRecord = { nameAr: "أحمد محمد علي حسن", approxAgeYears: 40, mobileE164: "+201001112223" };
    const stored: PatientRecord = { id: "s", nameAr: "أحمد محمد علي حسن", approxAgeYears: 41, mobileE164: "+201001112223" };
    const r = matchRecords(q, stored);
    expect(r.reasons.find((x) => x.attribute === "approxAge")?.result).toBe("partial");
    expect(r.reasons.find((x) => x.attribute === "dob")?.result).toBe("missing");
    const far = matchRecords(q, { ...stored, approxAgeYears: 70 });
    expect(far.reasons.find((x) => x.attribute === "approxAge")?.result).toBe("disagree");
    expect(far.score).toBeLessThan(r.score);
    // with a clock the stored dob can be compared to an approximate age
    const viaDob = matchRecords(q, { ...stored, approxAgeYears: undefined, dob: "1985-06-06" }, DEFAULT_MATCH_POLICY, { now: "2026-11-30T00:00:00Z" });
    expect(viaDob.reasons.find((x) => x.attribute === "approxAge")?.result).toBe("partial");
    const noClock = matchRecords(q, { ...stored, approxAgeYears: undefined, dob: "1985-06-06" });
    expect(noClock.reasons.find((x) => x.attribute === "approxAge")?.result).toBe("missing");
  });
  it("is deterministic", () => {
    const q: PatientRecord = { nameEn: "Ahmad Mohammed Aly Hasan", dob: "1985-06-06" };
    expect(JSON.stringify(matchRecords(q, cand))).toBe(JSON.stringify(matchRecords(q, cand)));
  });
  it("policy is configurable", () => {
    const q: PatientRecord = { nameEn: "Ahmad Mohammed Aly Hasan", dob: "1985-06-06", mobileE164: "+201001112223", sex: "male" };
    const strict = { ...DEFAULT_MATCH_POLICY, thresholds: { possible: 0.99, probable: 0.995 } };
    expect(matchRecords(q, cand, strict).outcome).toBe("NO_MATCH");
  });
  it("partial dates compare at their precision", () => {
    const r = matchRecords({ nameAr: "أحمد محمد علي حسن", dob: "1985" }, cand);
    expect(r.reasons.find((x) => x.attribute === "dob")?.result).toBe("partial");
    const w = matchRecords({ nameAr: "أحمد محمد علي حسن", dob: "1990" }, cand);
    expect(w.reasons.find((x) => x.attribute === "dob")?.result).toBe("disagree");
  });
});

describe("rankCandidates", () => {
  const candidates: PatientRecord[] = [
    { id: "far", nameAr: "سلمى نبيل رضا عيسى", dob: "1999-12-12" },
    { id: "id-match", nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1990-01-01", sex: "female" },
    { id: "near", nameAr: "فاطمة أحمد علي حسين", dob: "1990-01-01", sex: "female" },
    { id: "conflict", nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1971-01-01" },
  ];
  it("sorts VERIFIED, CONFLICT, POSSIBLE, NO_MATCH", () => {
    const q: PatientRecord = { nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد علي حسن", dob: "1990-01-01", sex: "female" };
    const r = rankCandidates(q, candidates);
    expect(r.map((x) => x.candidateId)).toEqual(["id-match", "conflict", "near", "far"]);
    expect(r.map((x) => x.outcome)).toEqual(["VERIFIED_EXISTING", "CONFLICT", "POSSIBLE_MATCH", "NO_MATCH"]);
  });
  it("ties are broken by candidate id and ids default to the position", () => {
    const r = rankCandidates({ nameAr: "فاطمة أحمد", dob: "1990-01-01" }, [{ nameAr: "فاطمة أحمد", dob: "1990-01-01" }, { nameAr: "فاطمة أحمد", dob: "1990-01-01" }]);
    expect(r.map((x) => x.candidateId)).toEqual(["#0", "#1"]);
  });
});

describe("FHIR mapping", () => {
  const rec: PatientRecord = { id: "p1", nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد", nameEn: "Fatma Ahmed", mobileE164: "+201012345678", mobileVerified: true, dob: "1990-01-01", sex: "female", previousNames: ["Fatma Sayed"], mrn: "M1" };
  it("toFhirPatient maps identifiers, names, telecom, gender, birthDate", () => {
    const p = toFhirPatient(rec);
    expect(p.resourceType).toBe("Patient");
    expect(p.identifier?.some((i) => i.system.endsWith("/national-id/EG") && i.value === "29001011234567")).toBe(true);
    expect(p.name?.map((n) => n.use)).toEqual(["official", "usual", "old"]);
    expect(p.telecom?.[0]).toEqual({ system: "phone", value: "+201012345678", use: "mobile" });
    expect(p.gender).toBe("female");
    expect(p.birthDate).toBe("1990-01-01");
  });
  it("approximate age never becomes birthDate", () => {
    const p = toFhirPatient({ id: "x", nameEn: "A B", approxAgeYears: 35 });
    expect(p.birthDate).toBeUndefined();
    expect(p.extension?.[0]).toMatchObject({ valueInteger: 35 });
  });
  it("match grades follow Patient/$match semantics", () => {
    const r = (outcome: "VERIFIED_EXISTING" | "POSSIBLE_MATCH" | "NO_MATCH" | "CONFLICT" | "INSUFFICIENT_INFO", score: number) => ({ candidateId: "p1", outcome, score, reasons: [] });
    expect(matchGrade(r("VERIFIED_EXISTING", 0.97))).toBe("certain");
    expect(matchGrade(r("POSSIBLE_MATCH", 0.85))).toBe("probable");
    expect(matchGrade(r("POSSIBLE_MATCH", 0.65))).toBe("possible");
    expect(matchGrade(r("NO_MATCH", 0))).toBe("certainly-not");
    expect(matchGrade(r("CONFLICT", 0.9))).toBe("possible");
    expect(matchGrade(r("INSUFFICIENT_INFO", 0))).toBeNull();
  });
  it("searchset bundle carries search.score and the match-grade extension", () => {
    const results = rankCandidates({ nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد", dob: "1990-01-01" }, [rec]);
    const bundle = matchToFhirBundle(results, new Map([["p1", rec]]));
    expect(bundle).toMatchObject({ resourceType: "Bundle", type: "searchset", total: 1 });
    expect(bundle.entry[0]!.search.mode).toBe("match");
    expect(bundle.entry[0]!.search.score).toBe(results[0]!.score);
    expect(bundle.entry[0]!.search.extension).toEqual([{ url: FHIR_MATCH_GRADE_URL, valueCode: "certain" }]);
    expect(bundle.entry[0]!.resource.id).toBe("p1");
    const params = matchToFhirParameters(results, { p1: rec });
    expect(params.parameter[0]!.name).toBe("return");
    expect(params.parameter[0]!.resource.total).toBe(1);
  });
  it("skips results without a record and insufficient results, and flags conflicts", () => {
    const conflict = rankCandidates({ nationalId: "29001011234567", nationalIdCountry: "EG", nameAr: "فاطمة أحمد", dob: "1971-01-01" }, [rec]);
    const b = matchToFhirBundle(conflict, new Map([["p1", rec]]));
    expect(b.entry[0]!.search.extension.map((e) => e.valueCode)).toEqual(["possible", "CONFLICT"]);
    expect(matchToFhirBundle(conflict, new Map()).total).toBe(0);
    expect(matchToFhirBundle(rankCandidates({ nameAr: "x" }, [rec]), new Map([["p1", rec]])).total).toBe(0);
  });
});

describe("consonant skeletons never make a given name agree (0.1.1)", () => {
  const sib = (nameEn: string, nameAr?: string): PatientRecord => ({ nameEn, nameAr, mobileE164: "+201001112223", dob: "2010-03-03", sex: "male" });
  for (const [a, b] of [["Omar Khaled Hassan", "Amr Khaled Hassan"], ["Mohamed Khaled Hassan", "Mahmoud Khaled Hassan"]] as const) {
    it(`${a} vs ${b} on one phone and dob: name is not 'agree'`, () => {
      const r = matchRecords(sib(a), sib(b));
      expect(r.reasons.find((x) => x.attribute === "name")?.result).not.toBe("agree");
      expect(r.outcome).not.toBe("VERIFIED_EXISTING");
    });
  }
  it("same Arabic name still agrees in-script", () => {
    const r = matchRecords(sib("x", "عمرو خالد حسن"), sib("y", "عمرو خالد حسن"));
    expect(r.reasons.find((x) => x.attribute === "name")?.result).toBe("agree");
  });
});
