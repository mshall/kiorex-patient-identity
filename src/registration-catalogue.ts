/**
 * Canonical registration field catalogue + versioned policy resolution.
 * Server derives eligible modes from product/workflow/policy — clients never pick Mode G freely.
 */
import type { RegistrationMode, RequirementField, Vertical } from "./completeness.js";
import { DEFAULT_ONBOARDING_POLICIES, isAnonymousRetailEligible, withRegistrationModes } from "./completeness.js";

export type FieldVisibility = "SYSTEM" | "REQUIRED" | "VISIBLE" | "CONDITIONAL" | "HIDDEN";

export type CatalogueFieldId =
  | "localPatientId"
  | "masterIdentityRef"
  | "providerScopedRef"
  | "organizationContext"
  | "branchContext"
  | "registrationSource"
  | "identityVerificationStatus"
  | "auditMetadata"
  | "legalName"
  | "originalScriptName"
  | "alternativeNames"
  | "dateOfBirth"
  | "dobPrecision"
  | "estimatedAge"
  | "clinicalSex"
  | "nationality"
  | "preferredLanguage"
  | "primaryTelephone"
  | "alternativeTelephone"
  | "email"
  | "contactRelationship"
  | "contactVerificationStatus"
  | "preferredContactChannel"
  | "documentType"
  | "documentNumber"
  | "documentIssuingCountry"
  | "documentIssuingAuthority"
  | "documentValidity"
  | "documentVerificationEvidence"
  | "address"
  | "serviceLocation"
  | "emergencyContact"
  | "guardian"
  | "delegation"
  | "insurance"
  | "referral"
  | "travelDocumentation";

export interface CatalogueField {
  id: CatalogueFieldId;
  category: "SYSTEM" | "PATIENT" | "CONTACT" | "IDENTITY_DOCUMENT" | "CONDITIONAL";
  /** Maps onto completeness RequirementField when applicable. */
  requirement?: RequirementField;
  /** Never invent placeholder national IDs / phones / DOBs. */
  allowPlaceholder: false;
}

export const REGISTRATION_FIELD_CATALOGUE: readonly CatalogueField[] = [
  { id: "localPatientId", category: "SYSTEM", allowPlaceholder: false },
  { id: "masterIdentityRef", category: "SYSTEM", allowPlaceholder: false },
  { id: "providerScopedRef", category: "SYSTEM", allowPlaceholder: false },
  { id: "organizationContext", category: "SYSTEM", allowPlaceholder: false },
  { id: "branchContext", category: "SYSTEM", allowPlaceholder: false },
  { id: "registrationSource", category: "SYSTEM", allowPlaceholder: false },
  { id: "identityVerificationStatus", category: "SYSTEM", allowPlaceholder: false },
  { id: "auditMetadata", category: "SYSTEM", allowPlaceholder: false },
  { id: "legalName", category: "PATIENT", requirement: "name", allowPlaceholder: false },
  { id: "originalScriptName", category: "PATIENT", requirement: "name", allowPlaceholder: false },
  { id: "alternativeNames", category: "PATIENT", allowPlaceholder: false },
  { id: "dateOfBirth", category: "PATIENT", requirement: "dob", allowPlaceholder: false },
  { id: "dobPrecision", category: "PATIENT", allowPlaceholder: false },
  { id: "estimatedAge", category: "PATIENT", requirement: "dobOrApproxAge", allowPlaceholder: false },
  { id: "clinicalSex", category: "PATIENT", requirement: "sex", allowPlaceholder: false },
  { id: "nationality", category: "PATIENT", allowPlaceholder: false },
  { id: "preferredLanguage", category: "PATIENT", allowPlaceholder: false },
  { id: "primaryTelephone", category: "CONTACT", requirement: "mobile", allowPlaceholder: false },
  { id: "alternativeTelephone", category: "CONTACT", allowPlaceholder: false },
  { id: "email", category: "CONTACT", allowPlaceholder: false },
  { id: "contactRelationship", category: "CONTACT", allowPlaceholder: false },
  { id: "contactVerificationStatus", category: "CONTACT", requirement: "mobileVerified", allowPlaceholder: false },
  { id: "preferredContactChannel", category: "CONTACT", allowPlaceholder: false },
  { id: "documentType", category: "IDENTITY_DOCUMENT", requirement: "identityDocument", allowPlaceholder: false },
  { id: "documentNumber", category: "IDENTITY_DOCUMENT", requirement: "identityDocument", allowPlaceholder: false },
  { id: "documentIssuingCountry", category: "IDENTITY_DOCUMENT", requirement: "identityDocument", allowPlaceholder: false },
  { id: "documentIssuingAuthority", category: "IDENTITY_DOCUMENT", allowPlaceholder: false },
  { id: "documentValidity", category: "IDENTITY_DOCUMENT", allowPlaceholder: false },
  { id: "documentVerificationEvidence", category: "IDENTITY_DOCUMENT", allowPlaceholder: false },
  { id: "address", category: "CONDITIONAL", requirement: "address", allowPlaceholder: false },
  { id: "serviceLocation", category: "CONDITIONAL", requirement: "serviceLocation", allowPlaceholder: false },
  { id: "emergencyContact", category: "CONDITIONAL", requirement: "emergencyContact", allowPlaceholder: false },
  { id: "guardian", category: "CONDITIONAL", requirement: "representative", allowPlaceholder: false },
  { id: "delegation", category: "CONDITIONAL", requirement: "representative", allowPlaceholder: false },
  { id: "insurance", category: "CONDITIONAL", allowPlaceholder: false },
  { id: "referral", category: "CONDITIONAL", allowPlaceholder: false },
  { id: "travelDocumentation", category: "CONDITIONAL", requirement: "travelDocument", allowPlaceholder: false },
] as const;

export type PolicyLayer =
  | "REGULATORY_CLINICAL_SAFETY"
  | "MARKET"
  | "PLATFORM"
  | "VERTICAL"
  | "ORGANIZATION"
  | "BRANCH";

export interface RegistrationPolicySlice {
  version: string;
  /** ISO date/instant from which this slice applies (inclusive). Required and validated. */
  effectiveFrom: string;
  /** Optional ISO date/instant after which the slice no longer applies (exclusive). */
  effectiveUntil?: string;
  layer: PolicyLayer;
  /** Modes the layer permits (intersected across layers). */
  allowedModes?: RegistrationMode[];
  requiredFields?: CatalogueFieldId[];
  visibleFields?: CatalogueFieldId[];
  acceptedDocumentTypes?: string[];
  /** Branch may only add visibility / optional fields — never remove regulatory required. */
  branchMayWeakenAssurance?: boolean;
}

export interface ResolvedRegistrationPolicy {
  version: string;
  layers: PolicyLayer[];
  allowedModes: RegistrationMode[];
  requiredFields: CatalogueFieldId[];
  visibleFields: CatalogueFieldId[];
  acceptedDocumentTypes: string[];
  /** Field id → visibility for UI progressive disclosure. */
  fieldVisibility: Record<CatalogueFieldId, FieldVisibility>;
}

const LAYER_ORDER: PolicyLayer[] = [
  "REGULATORY_CLINICAL_SAFETY",
  "MARKET",
  "PLATFORM",
  "VERTICAL",
  "ORGANIZATION",
  "BRANCH",
];

const ALL_MODES: RegistrationMode[] = [
  "A_QUICK_LOCAL",
  "B_STANDARD",
  "C_HIGH_ASSURANCE",
  "D_TEMPORARY_UNKNOWN",
  "E_AUTHORIZED_REPRESENTATIVE",
  "F_INTERNATIONAL",
  "G_ANONYMOUS_RETAIL",
];

/**
 * Resolve policy with precedence. Branch cannot weaken REGULATORY / MARKET assurance requirements.
 * Mode G is stripped unless vertical+workflow is anonymous-retail eligible.
 */
function instant(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/**
 * Resolve policy with precedence, deterministically at `asOf` (trusted server clock).
 * - Slices not yet effective or past effectiveUntil are ignored.
 * - Within one layer the slice with the latest effectiveFrom wins; two active slices with the same
 *   effectiveFrom are ambiguous and rejected (never selected by array order).
 * - Layers only ever narrow: allowed modes and accepted documents are INTERSECTED; required fields are unioned.
 * - Mode G is stripped unless the vertical + workflow is anonymous-retail eligible.
 * - Unknown workflows for the vertical are rejected.
 */
export function resolveRegistrationPolicy(input: {
  vertical: Vertical;
  workflow: string;
  asOf: string;
  slices: RegistrationPolicySlice[];
}): ResolvedRegistrationPolicy {
  const asOf = instant(input.asOf);
  if (asOf === null) throw new Error("POLICY_AS_OF_INVALID");
  const base = DEFAULT_ONBOARDING_POLICIES[input.vertical];
  if (!base || !Object.prototype.hasOwnProperty.call(withRegistrationModes(base).workflows, input.workflow)) {
    throw new Error("UNKNOWN_WORKFLOW");
  }

  const activeByLayer = new Map<PolicyLayer, RegistrationPolicySlice[]>();
  for (const s of input.slices) {
    if (!LAYER_ORDER.includes(s.layer)) throw new Error("POLICY_SLICE_INVALID: layer");
    const from = instant(s.effectiveFrom);
    if (from === null || typeof s.version !== "string" || !s.version) throw new Error("POLICY_SLICE_INVALID");
    let until: number | null = null;
    if (s.effectiveUntil !== undefined) {
      until = instant(s.effectiveUntil);
      if (until === null || until <= from) throw new Error("POLICY_SLICE_INVALID: effectiveUntil");
    }
    if (from > asOf || (until !== null && until <= asOf)) continue;
    const list = activeByLayer.get(s.layer) ?? [];
    list.push(s);
    activeByLayer.set(s.layer, list);
  }
  const byLayer = new Map<PolicyLayer, RegistrationPolicySlice>();
  for (const [layer, list] of activeByLayer) {
    const latest = Math.max(...list.map((s) => instant(s.effectiveFrom)!));
    const top = list.filter((s) => instant(s.effectiveFrom) === latest);
    if (top.length > 1) throw new Error(`POLICY_AMBIGUOUS: ${layer}`);
    byLayer.set(layer, top[0]!);
  }

  let allowedModes = [...ALL_MODES];
  const required = new Set<CatalogueFieldId>();
  const visible = new Set<CatalogueFieldId>();
  let docs: string[] | null = null;
  const layersUsed: PolicyLayer[] = [];
  const versions: string[] = [];

  for (const layer of LAYER_ORDER) {
    const slice = byLayer.get(layer);
    if (!slice) continue;
    layersUsed.push(layer);
    versions.push(`${layer}@${slice.version}`);
    if (layer === "BRANCH" && slice.branchMayWeakenAssurance) throw new Error("BRANCH_CANNOT_WEAKEN_ASSURANCE");
    if (slice.allowedModes) allowedModes = allowedModes.filter((m) => slice.allowedModes!.includes(m));
    for (const f of slice.requiredFields ?? []) required.add(f);
    for (const f of slice.visibleFields ?? []) visible.add(f);
    if (slice.acceptedDocumentTypes) {
      const next = slice.acceptedDocumentTypes;
      docs = docs === null ? [...new Set(next)] : docs.filter((d) => next.includes(d));
    }
  }
  const acceptedDocs = docs ?? ["NATIONAL_ID", "PASSPORT"];

  if (!isAnonymousRetailEligible(input.vertical, input.workflow)) {
    allowedModes = allowedModes.filter((m) => m !== "G_ANONYMOUS_RETAIL");
  }

  const fieldVisibility = {} as Record<CatalogueFieldId, FieldVisibility>;
  for (const f of REGISTRATION_FIELD_CATALOGUE) {
    if (f.category === "SYSTEM") fieldVisibility[f.id] = "SYSTEM";
    else if (required.has(f.id)) fieldVisibility[f.id] = "REQUIRED";
    else if (visible.has(f.id)) fieldVisibility[f.id] = "VISIBLE";
    else if (f.category === "CONDITIONAL") fieldVisibility[f.id] = "CONDITIONAL";
    else fieldVisibility[f.id] = "HIDDEN";
  }
  for (const id of required) visible.add(id);

  return {
    version: versions.join("|") || "empty",
    layers: layersUsed,
    allowedModes,
    requiredFields: [...required],
    visibleFields: [...visible],
    acceptedDocumentTypes: acceptedDocs,
    fieldVisibility,
  };
}

/** Derive mode eligibility for a request — never trust client-selected mode alone. */
export function deriveEligibleRegistrationModes(input: {
  vertical: Vertical;
  workflow: string;
  policy: ResolvedRegistrationPolicy;
  requestedMode?: RegistrationMode;
}): { eligible: RegistrationMode[]; selected: RegistrationMode | null; rejectedReason?: string } {
  // Independent re-check: never trust the supplied policy's mode list on its own.
  const eligible = input.policy.allowedModes.filter(
    (m) => ALL_MODES.includes(m) && (m !== "G_ANONYMOUS_RETAIL" || isAnonymousRetailEligible(input.vertical, input.workflow)),
  );
  if (!input.requestedMode) return { eligible, selected: eligible[0] ?? null };
  if (!eligible.includes(input.requestedMode)) {
    return {
      eligible,
      selected: null,
      rejectedReason:
        input.requestedMode === "G_ANONYMOUS_RETAIL"
          ? "MODE_G_PHARMACY_ONLY"
          : "MODE_NOT_PERMITTED_BY_POLICY",
    };
  }
  return { eligible, selected: input.requestedMode };
}
