/*
 * Internal identity assurance levels (NOT a claim of NIST/eIDAS or government IAL compliance).
 * Contact/account verification (IA2) never alone establishes legal identity.
 * OTP proves channel control, not legal identity.
 */

export type IdentityAssuranceLevel = "IA0" | "IA1" | "IA2" | "IA3" | "IA4";

export type AssuranceEvidenceKind =
  | "self_reported"
  | "contact_otp"
  | "account_authenticated"
  | "document_captured"
  | "document_examined"
  | "document_authenticated"
  | "holder_verified_in_person"
  | "authoritative_electronic" // reserved; adapters stay disabled until authorized
  | "fraud_controls_passed";

export interface AssuranceEvidenceRecord {
  kind: AssuranceEvidenceKind;
  /** ISO-8601 when evidence was verified (required for time-bound kinds). */
  verifiedAt?: string;
  /** ISO-8601 expiry; after this instant the evidence must not support high assurance. */
  validUntil?: string;
  /** When true, evidence is revoked and must not raise assurance. */
  revoked?: boolean;
  /** Provenance / source system id (opaque). */
  source?: string;
  /** Whether the evidence was bound to the account holder. */
  holderBound?: boolean;
}

export interface AssuranceAssessmentInput {
  /** Current best level already on the record (defaults IA0). Never trust alone after expiry. */
  current?: IdentityAssuranceLevel;
  evidence: AssuranceEvidenceKind[];
  /** Structured evidence with validity — preferred over bare kinds when present. */
  evidenceRecords?: AssuranceEvidenceRecord[];
  /** Evaluation time (ISO); defaults to now. */
  asOf?: string;
  /** When true, conflicting verified docs force downgrade consideration by the caller. */
  conflictingVerifiedEvidence?: boolean;
}

export interface AssuranceAssessment {
  level: IdentityAssuranceLevel;
  reasons: string[];
  /** True when evidence includes only channel/account control without documentary proof. */
  legalIdentityNotEstablished: boolean;
  /** Evidence kinds that were ignored because expired or revoked. */
  ignoredEvidence?: AssuranceEvidenceKind[];
}

const ORDER: IdentityAssuranceLevel[] = ["IA0", "IA1", "IA2", "IA3", "IA4"];

export function assuranceRank(level: IdentityAssuranceLevel): number {
  return ORDER.indexOf(level);
}

export function maxAssurance(a: IdentityAssuranceLevel, b: IdentityAssuranceLevel): IdentityAssuranceLevel {
  return assuranceRank(a) >= assuranceRank(b) ? a : b;
}

/**
 * Active (non-revoked, non-expired) evidence kinds at `asOfIso`.
 * Pure: when `asOfIso` is omitted, expiry is not evaluated (revocation still applies).
 */
export function activeEvidenceKinds(
  kinds: AssuranceEvidenceKind[],
  records: AssuranceEvidenceRecord[] | undefined,
  asOfIso?: string,
): { active: AssuranceEvidenceKind[]; ignored: AssuranceEvidenceKind[] } {
  const asOf = asOfIso ? Date.parse(asOfIso) : Number.NaN;
  const ignored: AssuranceEvidenceKind[] = [];
  if (!records?.length) return { active: [...kinds], ignored };
  const activeFromRecords: AssuranceEvidenceKind[] = [];
  for (const r of records) {
    if (r.revoked) {
      ignored.push(r.kind);
      continue;
    }
    const until = r.validUntil ? Date.parse(r.validUntil) : Number.NaN;
    if (Number.isFinite(asOf) && Number.isFinite(until) && until <= asOf) {
      ignored.push(r.kind);
      continue;
    }
    activeFromRecords.push(r.kind);
  }
  // Bare kinds without a record are still accepted (legacy callers); records that expired are dropped.
  const recorded = new Set(records.map((r) => r.kind));
  const bare = kinds.filter((k) => !recorded.has(k));
  return { active: [...new Set([...activeFromRecords, ...bare])], ignored };
}

/**
 * Pure assessment from evidence kinds. Does not invent government verification.
 * `authoritative_electronic` alone does not raise to IA4 without holder verification / fraud controls.
 * Expired or revoked evidence records do not support high-assurance actions; historical IA3/IA4
 * on `current` is not preserved solely because the account later authenticated (IA2).
 */
export function assessAssurance(input: AssuranceAssessmentInput): AssuranceAssessment {
  const reasons: string[] = [];
  const { active, ignored } = activeEvidenceKinds(input.evidence, input.evidenceRecords, input.asOf);
  const set = new Set(active);
  // Do not carry forward high assurance from `current` without fresh documentary evidence.
  let level: IdentityAssuranceLevel = "IA0";
  const prior = input.current ?? "IA0";
  if (assuranceRank(prior) >= assuranceRank("IA3") && !ignored.length && set.size === 0) {
    // Explicit empty evidence with a claimed prior high level → downgrade; authentication alone is not enough.
    reasons.push("prior_assurance_not_revalidated");
  }

  if (set.size === 0) {
    reasons.push("no_evidence");
    if (ignored.length) reasons.push("evidence_expired_or_revoked");
    return { level: "IA0", reasons, legalIdentityNotEstablished: true, ignoredEvidence: ignored.length ? ignored : undefined };
  }

  if (set.has("self_reported")) {
    level = maxAssurance(level, "IA1");
    reasons.push("self_reported");
  }
  if (set.has("contact_otp") || set.has("account_authenticated")) {
    level = maxAssurance(level, "IA2");
    reasons.push(set.has("contact_otp") ? "contact_verified" : "account_authenticated");
  }

  const strongDoc =
    set.has("document_examined") ||
    set.has("document_authenticated") ||
    set.has("authoritative_electronic");
  if (strongDoc || set.has("document_captured")) {
    if (strongDoc) {
      level = maxAssurance(level, "IA3");
      reasons.push("strong_document_evidence");
    } else {
      level = maxAssurance(level, "IA2");
      reasons.push("document_captured_only");
    }
  }

  if (
    strongDoc &&
    set.has("holder_verified_in_person") &&
    set.has("fraud_controls_passed")
  ) {
    level = maxAssurance(level, "IA4");
    reasons.push("high_assurance_holder_and_fraud");
  }

  if (input.conflictingVerifiedEvidence) {
    reasons.push("conflicting_verified_evidence");
    // Cap at IA1 until resolved; callers must not treat as verified match.
    if (assuranceRank(level) > assuranceRank("IA1")) level = "IA1";
  }

  const legalIdentityNotEstablished =
    assuranceRank(level) < assuranceRank("IA3") ||
    (!strongDoc && !set.has("holder_verified_in_person"));

  if (ignored.length) reasons.push("evidence_expired_or_revoked");
  return { level, reasons, legalIdentityNotEstablished, ignoredEvidence: ignored.length ? ignored : undefined };
}

/** Operation policies: minimum assurance before a sensitive identity action. */
export type IdentityOperation =
  | "marketplace_browse"
  | "account_register"
  | "routine_appointment"
  | "link_historical_records"
  | "cross_provider_clinical_access"
  | "surgical_coordination"
  | "insurance_service"
  | "sensitive_prescription"
  | "international_patient";

export const OPERATION_MIN_ASSURANCE: Record<IdentityOperation, IdentityAssuranceLevel> = {
  marketplace_browse: "IA0",
  account_register: "IA1",
  routine_appointment: "IA1",
  link_historical_records: "IA3",
  cross_provider_clinical_access: "IA3",
  surgical_coordination: "IA3",
  insurance_service: "IA2",
  sensitive_prescription: "IA2",
  international_patient: "IA3",
};

export function meetsOperationAssurance(
  level: IdentityAssuranceLevel,
  operation: IdentityOperation,
): boolean {
  return assuranceRank(level) >= assuranceRank(OPERATION_MIN_ASSURANCE[operation]);
}
