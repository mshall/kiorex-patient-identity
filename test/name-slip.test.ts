import { describe, expect, it } from "vitest";
import { buildExistingIndex, matchRecords, rankCandidates, type PatientRecord } from "../src/index.js";

// Synthetic people only.
const stored: PatientRecord = { id: "p1", nameAr: "مصطفى محمود حسن السيد", dob: "1985-03-07", sex: "male" };
const find = (q: PatientRecord) => rankCandidates(q, buildExistingIndex([stored])(q))[0];

describe("a mistyped given name (V4.3 section 19)", () => {
  it.each(["مصطى محمود حسن السيد", "مصفطى محمود حسن السيد", "مصطلى محمود حسن السيد"])("retrieves %s and asks a person to decide", (nameAr) => {
    expect(find({ nameAr, dob: "1985-03-07", sex: "male" })).toMatchObject({ candidateId: "p1", outcome: "POSSIBLE_MATCH" });
  });
  it("never verifies on it, and does not apply it without the exact birth date", () => {
    const q = { nameAr: "مصطى محمود حسن السيد", dob: "1985-03-07", sex: "male" as const };
    expect(matchRecords(q, stored).outcome).not.toBe("VERIFIED_EXISTING");
    expect(matchRecords({ ...q, dob: "1985-03-08" }, stored).outcome).toBe("NO_MATCH");
    expect(matchRecords({ ...q, sex: "female" }, stored).outcome).not.toBe("VERIFIED_EXISTING");
  });
  it("leaves a sibling with a clearly different given name unmatched", () => {
    expect(matchRecords({ nameAr: "كريم محمود حسن السيد", dob: "1985-03-07", sex: "male" }, stored).outcome).toBe("NO_MATCH");
  });
});

describe("a slip in the Latin spelling or in the spacing (D-QUAL-01)", () => {
  const latin: PatientRecord = { id: "p2", nameEn: "Hesham Amr Elmasry", dob: "1947-04-01", sex: "male" };
  it.each(["Hseham Amr Elmasry", "Heshm Amr Elmasry", "HeshamAmr Elmasry", "Hesham AmrElmasry", "Hesham mr Elmasry"])("sends %s to review, never verified", (nameEn) => {
    expect(matchRecords({ nameEn, dob: "1947-04-01", sex: "male" }, latin).outcome).toBe("POSSIBLE_MATCH");
    expect(matchRecords({ nameEn, dob: "1947-04-02", sex: "male" }, latin).outcome).toBe("NO_MATCH");
  });
  it("does not raise it for a clearly different given name", () => {
    expect(matchRecords({ nameEn: "Karim Amr Elmasry", dob: "1947-04-01", sex: "male" }, latin).outcome).toBe("NO_MATCH");
  });
});
