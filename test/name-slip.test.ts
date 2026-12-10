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
