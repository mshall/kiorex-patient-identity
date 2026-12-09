import { describe, expect, it } from "vitest";
import { assessAssurance, activeEvidenceKinds, type AssuranceEvidenceRecord } from "../src/assurance.js";

const NOW = "2026-12-09T10:00:00Z";
const rec = (kind: AssuranceEvidenceRecord["kind"], extra: Partial<AssuranceEvidenceRecord> = {}): AssuranceEvidenceRecord => ({
  kind,
  verifiedAt: "2026-12-01T00:00:00Z",
  source: "staff:reception-7",
  holderBound: true,
  ...extra,
});
const fullIa4 = (): AssuranceEvidenceRecord[] => [
  rec("document_examined", { subjectRef: "p1" }),
  rec("holder_verified_in_person", { subjectRef: "p1" }),
  rec("fraud_controls_passed", { subjectRef: "p1" }),
];

describe("B2 assurance: bare kinds", () => {
  it("bare document/holder/fraud kinds never reach IA3 or IA4", () => {
    const r = assessAssurance({ evidence: ["document_authenticated", "holder_verified_in_person", "fraud_controls_passed"], asOf: NOW });
    expect(["IA0", "IA1", "IA2"]).toContain(r.level);
    expect(r.reasons).toContain("bare_evidence_capped");
  });
  it("authoritative_electronic bare is capped too", () => {
    expect(assessAssurance({ evidence: ["authoritative_electronic"], asOf: NOW }).level).not.toBe("IA3");
  });
  it("bare otp still IA2 (approved low assurance)", () => {
    expect(assessAssurance({ evidence: ["contact_otp"], asOf: NOW }).level).toBe("IA2");
  });
  it("a record-backed kind is not duplicated by a bare kind to sidestep revocation", () => {
    const r = assessAssurance({
      evidence: ["document_examined"],
      evidenceRecords: [rec("document_examined", { revoked: true })],
      asOf: NOW,
    });
    expect(r.level).toBe("IA0");
  });
});

describe("B2 assurance: time handling fails closed", () => {
  it("missing asOf: records are not trusted", () => {
    const r = assessAssurance({ evidence: [], evidenceRecords: fullIa4() });
    expect(r.level).not.toBe("IA4");
    expect(r.level).not.toBe("IA3");
    expect(r.reasons).toContain("as_of_missing_or_invalid");
  });
  it("invalid asOf fails closed", () => {
    expect(assessAssurance({ evidence: [], evidenceRecords: fullIa4(), asOf: "garbage" }).level).not.toBe("IA4");
  });
  it("invalid validUntil date is rejected, not treated as non-expiring", () => {
    const recs = fullIa4();
    recs[0] = rec("document_examined", { validUntil: "not-a-date", subjectRef: "p1" });
    const r = assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW });
    expect(r.level).not.toBe("IA4");
    expect(r.ignoredEvidence).toContain("document_examined");
  });
  it("future verifiedAt, missing verifiedAt, missing source are rejected", () => {
    for (const bad of [{ verifiedAt: "2027-01-01T00:00:00Z" }, { verifiedAt: undefined }, { source: "" }, { source: undefined }, { verifiedAt: "nope" }]) {
      const recs = fullIa4();
      recs[0] = { ...recs[0]!, ...bad } as AssuranceEvidenceRecord;
      const r = assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW });
      expect(r.level, JSON.stringify(bad)).not.toBe("IA4");
      expect(r.level, JSON.stringify(bad)).not.toBe("IA3");
    }
  });
  it("validUntil before verifiedAt is malformed", () => {
    const recs = fullIa4();
    recs[0] = rec("document_examined", { validUntil: "2026-11-01T00:00:00Z", subjectRef: "p1" });
    expect(assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW }).level).not.toBe("IA4");
  });
  it("expiry exactly at asOf is expired", () => {
    const recs = fullIa4();
    recs[0] = rec("document_examined", { validUntil: NOW, subjectRef: "p1" });
    expect(assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW }).level).not.toBe("IA4");
  });
  it("unknown kind rejected", () => {
    const r = activeEvidenceKinds([], [{ kind: "government_said_so" as never, verifiedAt: "2026-12-01T00:00:00Z", source: "x" }], NOW);
    expect(r.active).toEqual([]);
  });
});

describe("B2 assurance: positive path and holder / subject checks", () => {
  it("valid records reach IA4", () => {
    expect(assessAssurance({ evidence: [], evidenceRecords: fullIa4(), asOf: NOW, expectedSubjectRef: "p1" }).level).toBe("IA4");
  });
  it("holder verification without holderBound does not count", () => {
    const recs = fullIa4();
    recs[1] = rec("holder_verified_in_person", { holderBound: false, subjectRef: "p1" });
    const r = assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW });
    expect(r.level).toBe("IA3");
  });
  it("evidence for a different subject is ignored (wrong holder / document reuse)", () => {
    const r = assessAssurance({ evidence: [], evidenceRecords: fullIa4(), asOf: NOW, expectedSubjectRef: "p2" });
    expect(["IA0", "IA1", "IA2"]).toContain(r.level);
    expect(r.reasons).toContain("evidence_subject_mismatch");
  });
  it("records for two different subjects conflict and cap at IA1", () => {
    const recs = fullIa4();
    recs[1] = rec("holder_verified_in_person", { subjectRef: "p9" });
    const r = assessAssurance({ evidence: [], evidenceRecords: recs, asOf: NOW });
    expect(["IA0", "IA1"]).toContain(r.level);
  });
  it("claimed prior IA4 with no evidence is IA0", () => {
    expect(assessAssurance({ evidence: [], current: "IA4", asOf: NOW }).level).toBe("IA0");
  });
  it("stale proof: expired doc leaves otp only at IA2", () => {
    const r = assessAssurance({
      evidence: [],
      evidenceRecords: [rec("document_examined", { validUntil: "2026-12-02T00:00:00Z" }), rec("contact_otp")],
      asOf: NOW,
      current: "IA4",
    });
    expect(r.level).toBe("IA2");
  });
});
