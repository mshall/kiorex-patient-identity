import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assessAssurance,
  assessRegistrationMode,
  evaluateLinkingAuthorization,
  generateKupid,
  isKupid,
  meetsOperationAssurance,
  providerScopedPatientRef,
  resolutionStateFromMatch,
  withRegistrationModes,
  DEFAULT_ONBOARDING_POLICIES,
} from "../src/index.js";

describe("KUPID", () => {
  it("generates opaque non-guessable ids that validate", () => {
    const a = generateKupid(() => randomBytes(16));
    const b = generateKupid(() => randomBytes(16));
    expect(isKupid(a)).toBe(true);
    expect(isKupid(b)).toBe(true);
    expect(a).not.toBe(b);
    expect(a.startsWith("kupid_")).toBe(true);
    expect(isKupid("kupid_short")).toBe(false);
    expect(isKupid("kxpr_abc")).toBe(false);
  });

  it("builds pairwise provider refs from KUPID without exposing master id shape", () => {
    const kupid = generateKupid(() => Buffer.alloc(16, 7));
    const hmac = (data: string) => createHmac("sha256", "test-key-material!!").update(data).digest();
    const clinic = providerScopedPatientRef(kupid, "org_a", "CLINIC", hmac);
    const lab = providerScopedPatientRef(kupid, "org_a", "LAB", hmac);
    expect(clinic.startsWith("kxpl_")).toBe(true);
    expect(clinic).not.toBe(lab);
    expect(clinic).not.toContain(kupid);
  });
});

describe("assurance", () => {
  it("OTP alone reaches IA2 and does not establish legal identity", () => {
    const r = assessAssurance({ evidence: ["contact_otp"] });
    expect(r.level).toBe("IA2");
    expect(r.legalIdentityNotEstablished).toBe(true);
    expect(meetsOperationAssurance(r.level, "link_historical_records")).toBe(false);
  });

  it("document examined + holder + fraud reaches IA4", () => {
    const r = assessAssurance({
      evidence: ["document_examined", "holder_verified_in_person", "fraud_controls_passed"],
    });
    expect(r.level).toBe("IA4");
  });

  it("conflicting verified evidence caps at IA1", () => {
    const r = assessAssurance({
      evidence: ["document_authenticated", "holder_verified_in_person", "fraud_controls_passed"],
      conflictingVerifiedEvidence: true,
    });
    expect(r.level).toBe("IA1");
    expect(r.reasons).toContain("conflicting_verified_evidence");
  });
});

describe("linking authorization gate", () => {
  it("never grants clinical access from identity match alone", () => {
    const r = evaluateLinkingAuthorization({
      matchOutcome: "VERIFIED_EXISTING",
      resolutionState: resolutionStateFromMatch("VERIFIED_EXISTING"),
      assurance: "IA3",
      linkingAuthorized: true,
      centralMatchingPermitted: true,
      clinicalAccessRequested: true,
    });
    expect(r.mayGrantClinicalAccess).toBe(false);
    expect(r.blockers).toContain("clinical_access_requires_separate_authorization");
  });

  it("blocks probabilistic POSSIBLE_MATCH from creating a link", () => {
    const r = evaluateLinkingAuthorization({
      matchOutcome: "POSSIBLE_MATCH",
      resolutionState: "POSSIBLE_MATCH",
      assurance: "IA2",
      linkingAuthorized: true,
      centralMatchingPermitted: true,
    });
    expect(r.mayCreateProviderPatientLink).toBe(false);
    expect(r.blockers).toContain("probabilistic_match_insufficient");
  });

  it("allows verified match with IA3 and explicit link authorization", () => {
    const r = evaluateLinkingAuthorization({
      matchOutcome: "VERIFIED_EXISTING",
      resolutionState: "VERIFIED_MATCH",
      assurance: "IA3",
      linkingAuthorized: true,
      centralMatchingPermitted: true,
    });
    expect(r.mayCreateProviderPatientLink).toBe(true);
    expect(r.state).toBe("LINK_AUTHORIZED");
    expect(r.mayGrantClinicalAccess).toBe(false);
  });
});

describe("registration modes", () => {
  it("Mode G anonymous retail never requires a patient", () => {
    const r = assessRegistrationMode({}, "pharmacy", "G_ANONYMOUS_RETAIL");
    expect(r.blocking).toBe(false);
    expect(r.missingRequired).toEqual([]);
  });

  it("Mode D temporary/unknown never blocks care", () => {
    const r = assessRegistrationMode({ sex: "unknown" }, "clinic", "D_TEMPORARY_UNKNOWN");
    expect(r.blocking).toBe(false);
    expect(r.provisional).toBe(true);
  });

  it("Mode F international requires travel document", () => {
    const r = assessRegistrationMode(
      { nameEn: "John Smith", dob: "1990-01-01" },
      "clinic",
      "F_INTERNATIONAL",
    );
    expect(r.blocking).toBe(true);
    expect(r.missingRequired).toContain("travelDocument");
  });

  it("dental and nurse policies exist", () => {
    expect(DEFAULT_ONBOARDING_POLICIES.dental.vertical).toBe("dental");
    expect(DEFAULT_ONBOARDING_POLICIES.nurse.defaultWorkflow).toBe("home_visit");
    const nurse = withRegistrationModes(DEFAULT_ONBOARDING_POLICIES.nurse);
    expect(nurse.workflows.home_visit?.patientRequired).toBe(true);
  });
});
