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
  /** ISO-8601 when evidence was verified. REQUIRED: a record without a valid verifiedAt is rejected. */
  verifiedAt?: string;
  /** ISO-8601 expiry; at or after this instant the evidence no longer counts. Invalid values reject the record. */
  validUntil?: string;
  /** When true, evidence is revoked and must not raise assurance. */
  revoked?: boolean;
  /** Server-derived provenance / verifier id (opaque). REQUIRED. Never copy from a client claim. */
  source?: string;
  /** Whether the evidence was bound to the person (holder match). Required for holder_verified_in_person. */
  holderBound?: boolean;
  /** Opaque id of the person this evidence is about. Mismatch with expectedSubjectRef ignores the record. */
  subjectRef?: string;
}

export interface AssuranceAssessmentInput {
  /** Claimed prior level. NEVER trusted: the level is always re-derived from evidence. */
  current?: IdentityAssuranceLevel;
  /**
   * Bare kinds (legacy callers). They carry no provenance, so they can support at most IA2 and
   * never IA3/IA4 or any high-risk operation.
   */
  evidence: AssuranceEvidenceKind[];
  /** Structured, server-derived evidence. Required for IA3/IA4. */
  evidenceRecords?: AssuranceEvidenceRecord[];
  /**
   * Evaluation time (ISO) from a TRUSTED server clock (see assessAssuranceNow). Required to trust any
   * record: if missing or invalid every record is ignored (fail closed).
   */
  asOf?: string;
  /** When set, records about a different subject are ignored. */
  expectedSubjectRef?: string;
  /** Caller knows of contradictory verified evidence. */
  conflictingVerifiedEvidence?: boolean;
}

export interface AssuranceAssessment {
  level: IdentityAssuranceLevel;
  reasons: string[];
  /** True when evidence includes only channel/account control without documentary proof. */
  legalIdentityNotEstablished: boolean;
  /** Evidence kinds that were ignored because expired, revoked, malformed or about someone else. */
  ignoredEvidence?: AssuranceEvidenceKind[];
}

const ORDER: IdentityAssuranceLevel[] = ["IA0", "IA1", "IA2", "IA3", "IA4"];
const KINDS: readonly AssuranceEvidenceKind[] = [
  "self_reported", "contact_otp", "account_authenticated", "document_captured", "document_examined",
  "document_authenticated", "holder_verified_in_person", "authoritative_electronic", "fraud_controls_passed",
];

export function assuranceRank(level: IdentityAssuranceLevel): number {
  return ORDER.indexOf(level);
}

export function maxAssurance(a: IdentityAssuranceLevel, b: IdentityAssuranceLevel): IdentityAssuranceLevel {
  return assuranceRank(a) >= assuranceRank(b) ? a : b;
}

/** Strict ISO-8601 instant parse; null when not a real instant. */
function parseInstant(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

type RecordVerdict = { ok: true } | { ok: false; why: string };

function validateRecord(r: AssuranceEvidenceRecord, asOf: number): RecordVerdict {
  if (!r || typeof r !== "object" || !KINDS.includes(r.kind)) return { ok: false, why: "unknown_kind" };
  if (r.revoked === true) return { ok: false, why: "revoked" };
  if (r.revoked !== undefined && r.revoked !== false) return { ok: false, why: "malformed_revoked" };
  const verified = parseInstant(r.verifiedAt);
  if (verified === null) return { ok: false, why: "verified_at_invalid" };
  if (verified > asOf) return { ok: false, why: "verified_at_in_future" };
  if (typeof r.source !== "string" || r.source.trim() === "") return { ok: false, why: "source_missing" };
  if (r.validUntil !== undefined) {
    const until = parseInstant(r.validUntil);
    if (until === null) return { ok: false, why: "valid_until_invalid" };
    if (until <= verified) return { ok: false, why: "valid_until_before_verified" };
    if (until <= asOf) return { ok: false, why: "expired" };
  }
  if (r.kind === "holder_verified_in_person" && r.holderBound !== true) return { ok: false, why: "holder_not_bound" };
  return { ok: true };
}

/**
 * Active evidence at `asOfIso`. Bare kinds are returned separately because they carry no provenance.
 * Records are trusted only with a valid asOf; otherwise ALL records are ignored (fail closed).
 * A bare kind never resurrects a kind whose record was rejected.
 */
export function activeEvidenceKinds(
  kinds: AssuranceEvidenceKind[],
  records: AssuranceEvidenceRecord[] | undefined,
  asOfIso?: string,
  expectedSubjectRef?: string,
): { active: AssuranceEvidenceKind[]; bare: AssuranceEvidenceKind[]; ignored: AssuranceEvidenceKind[]; reasons: string[]; subjects: string[] } {
  const ignored: AssuranceEvidenceKind[] = [];
  const reasons: string[] = [];
  const active: AssuranceEvidenceKind[] = [];
  const subjects = new Set<string>();
  const asOf = parseInstant(asOfIso);
  const recordedKinds = new Set<AssuranceEvidenceKind>();
  for (const r of records ?? []) {
    if (r && KINDS.includes(r.kind)) recordedKinds.add(r.kind);
    if (asOf === null) {
      if (r && KINDS.includes(r.kind)) ignored.push(r.kind);
      continue;
    }
    const v = validateRecord(r, asOf);
    if (!v.ok) {
      if (r && KINDS.includes(r.kind)) ignored.push(r.kind);
      reasons.push(`evidence_${v.why}`);
      continue;
    }
    if (expectedSubjectRef !== undefined && r.subjectRef !== expectedSubjectRef) {
      ignored.push(r.kind);
      reasons.push("evidence_subject_mismatch");
      continue;
    }
    if (r.subjectRef) subjects.add(r.subjectRef);
    active.push(r.kind);
  }
  if ((records?.length ?? 0) > 0 && asOf === null) reasons.push("as_of_missing_or_invalid");
  const bare = [...new Set(kinds.filter((k) => KINDS.includes(k) && !recordedKinds.has(k)))];
  return { active: [...new Set(active)], bare, ignored, reasons, subjects: [...subjects] };
}

/**
 * Pure assessment. Does not invent government verification.
 * - Level is always derived from evidence; `current` is never trusted.
 * - Bare kinds cap at IA2. IA3/IA4 need valid, provenance-carrying, subject-matched records.
 * - IA3 needs examined/authenticated document evidence; IA4 also needs a holder-bound in-person check and fraud controls.
 */
export function assessAssurance(input: AssuranceAssessmentInput): AssuranceAssessment {
  const { active, bare, ignored, reasons, subjects } = activeEvidenceKinds(
    input.evidence, input.evidenceRecords, input.asOf, input.expectedSubjectRef,
  );
  const set = new Set<AssuranceEvidenceKind>(active);
  const bareSet = new Set<AssuranceEvidenceKind>(bare);
  let level: IdentityAssuranceLevel = "IA0";

  if (assuranceRank(input.current ?? "IA0") >= assuranceRank("IA3") && !set.size) reasons.push("prior_assurance_not_revalidated");

  // Bare kinds: low assurance only.
  if (bareSet.has("self_reported")) { level = maxAssurance(level, "IA1"); reasons.push("self_reported"); }
  if (bareSet.has("contact_otp") || bareSet.has("account_authenticated")) { level = maxAssurance(level, "IA2"); reasons.push("contact_or_account_bare"); }
  const bareHigh = [...bareSet].some((k) => ["document_captured", "document_examined", "document_authenticated", "authoritative_electronic", "holder_verified_in_person", "fraud_controls_passed"].includes(k));
  if (bareHigh) { level = maxAssurance(level, "IA1"); reasons.push("bare_evidence_capped"); }

  if (set.has("self_reported")) { level = maxAssurance(level, "IA1"); reasons.push("self_reported"); }
  if (set.has("contact_otp") || set.has("account_authenticated")) {
    level = maxAssurance(level, "IA2");
    reasons.push(set.has("contact_otp") ? "contact_verified" : "account_authenticated");
  }
  const strongDoc = set.has("document_examined") || set.has("document_authenticated") || set.has("authoritative_electronic");
  if (strongDoc) { level = maxAssurance(level, "IA3"); reasons.push("strong_document_evidence"); }
  else if (set.has("document_captured")) { level = maxAssurance(level, "IA2"); reasons.push("document_captured_only"); }

  if (strongDoc && set.has("holder_verified_in_person") && set.has("fraud_controls_passed")) {
    level = maxAssurance(level, "IA4");
    reasons.push("high_assurance_holder_and_fraud");
  }

  if (subjects.length > 1) {
    reasons.push("evidence_subjects_conflict");
    if (assuranceRank(level) > assuranceRank("IA1")) level = "IA1";
  }
  if (input.conflictingVerifiedEvidence) {
    reasons.push("conflicting_verified_evidence");
    if (assuranceRank(level) > assuranceRank("IA1")) level = "IA1";
  }
  if (level === "IA0") reasons.push("no_evidence");
  if (ignored.length) reasons.push("evidence_expired_or_revoked");

  const legalIdentityNotEstablished = assuranceRank(level) < assuranceRank("IA3");
  return { level, reasons: [...new Set(reasons)], legalIdentityNotEstablished, ignoredEvidence: ignored.length ? [...new Set(ignored)] : undefined };
}

/**
 * API-path entry point: evaluates at the server's trusted clock (passed in; the package stays pure and
 * never reads the system time itself). Callers cannot supply asOf.
 */
export function assessAssuranceNow(
  input: Omit<AssuranceAssessmentInput, "asOf">,
  clock: () => Date,
): AssuranceAssessment {
  return assessAssurance({ ...input, asOf: clock().toISOString() });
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
