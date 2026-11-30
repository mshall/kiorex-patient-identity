import { parseIsoDate } from "./dates.js";
import type { PatientRecord } from "./matching.js";

/*
 * Registration levels:
 *  L1 QUICK     the minimum to serve the patient safely in this vertical
 *  L2 STANDARD  normal registration
 *  L3 VERIFIED  an identity document captured and a verified mobile (document capture is NOT government verification)
 *  L4 EXTENDED  address and emergency contact on top
 * Levels are cumulative: a record is at level N when it has every field required for L1..N.
 * `approxAgeYears` satisfies only the "dobOrApproxAge" requirement and never the "dob" requirement.
 */

export type RegistrationLevel = "L1" | "L2" | "L3" | "L4";
export type AchievedLevel = "NONE" | RegistrationLevel;
export type Vertical = "clinic" | "pharmacy" | "lab" | "radiology" | "hospital" | "kiorex";

export type RequirementField =
  | "name" | "dob" | "dobOrApproxAge" | "sex" | "mobile" | "mobileVerified" | "identityDocument" | "address" | "emergencyContact";

export interface CompletenessRecord extends PatientRecord {
  address?: { governorate?: string; locality?: string; line?: string };
  emergencyContact?: { name?: string; phoneE164?: string };
}

export interface WorkflowRule {
  /** false = no patient record is needed at all (e.g. pharmacy retail OTC). Never blocking. */
  patientRequired: boolean;
  /** Level that must be reached for the workflow to proceed. Default L1. */
  requiredLevel?: RegistrationLevel;
  /** When set, replaces the level based requirement with exactly these fields. */
  requiredFields?: RequirementField[];
  /** Emergency style: never blocks; below the requirement the record is provisional. */
  neverBlocking?: boolean;
  /** Fields that make a provisional record usable (documentation only; emergency: sex + approximate age). */
  provisionalFields?: RequirementField[];
}

export interface VerticalOnboardingPolicy {
  vertical: Vertical;
  levels: Record<RegistrationLevel, RequirementField[]>;
  workflows: Record<string, WorkflowRule>;
  defaultWorkflow: string;
}

export interface CompletenessAssessment {
  level: AchievedLevel;
  /** Fields still missing for each higher level (cumulative from what is already missing). */
  missingFor: { L2: RequirementField[]; L3: RequirementField[]; L4: RequirementField[] };
  /** Fields missing for the workflow's own requirement. */
  missingRequired: RequirementField[];
  blocking: boolean;
  provisional: boolean;
}

const nonEmpty = (s?: string) => typeof s === "string" && s.trim().length > 0;

const CHECKS: Record<RequirementField, (r: CompletenessRecord) => boolean> = {
  name: (r) => nonEmpty(r.nameAr) || nonEmpty(r.nameEn),
  dob: (r) => parseIsoDate(r.dob) !== null,
  dobOrApproxAge: (r) => parseIsoDate(r.dob) !== null || (typeof r.approxAgeYears === "number" && r.approxAgeYears >= 0 && r.approxAgeYears <= 120),
  sex: (r) => r.sex === "male" || r.sex === "female" || r.sex === "other",
  mobile: (r) => nonEmpty(r.mobileE164),
  mobileVerified: (r) => nonEmpty(r.mobileE164) && r.mobileVerified === true,
  identityDocument: (r) => (nonEmpty(r.nationalId) && nonEmpty(r.nationalIdCountry)) || (nonEmpty(r.passportNo) && nonEmpty(r.passportCountry)),
  address: (r) => !!r.address && (nonEmpty(r.address.governorate) || nonEmpty(r.address.locality) || nonEmpty(r.address.line)),
  emergencyContact: (r) => !!r.emergencyContact && (nonEmpty(r.emergencyContact.phoneE164) || nonEmpty(r.emergencyContact.name)),
};

export function hasField(r: CompletenessRecord, f: RequirementField): boolean {
  return CHECKS[f](r);
}

const missing = (r: CompletenessRecord, fields: RequirementField[]) => [...new Set(fields)].filter((f) => !CHECKS[f](r));

const LEVEL_ORDER: RegistrationLevel[] = ["L1", "L2", "L3", "L4"];

function cumulative(policy: VerticalOnboardingPolicy, upTo: RegistrationLevel): RequirementField[] {
  const out: RequirementField[] = [];
  for (const l of LEVEL_ORDER) { out.push(...policy.levels[l]); if (l === upTo) break; }
  return out;
}

const STANDARD_WORKFLOWS: Record<string, WorkflowRule> = {
  standard: { patientRequired: true },
  emergency: { patientRequired: true, neverBlocking: true, requiredFields: ["sex", "dobOrApproxAge"], provisionalFields: ["sex", "dobOrApproxAge"] },
};

export const DEFAULT_ONBOARDING_POLICIES: Record<Vertical, VerticalOnboardingPolicy> = {
  clinic: {
    vertical: "clinic", defaultWorkflow: "standard",
    levels: { L1: ["name", "mobile"], L2: ["dob", "sex"], L3: ["identityDocument", "mobileVerified"], L4: ["address", "emergencyContact"] },
    workflows: { ...STANDARD_WORKFLOWS, walk_in_quick: { patientRequired: true, requiredLevel: "L1" } },
  },
  pharmacy: {
    vertical: "pharmacy", defaultWorkflow: "prescription_dispense",
    levels: { L1: ["name"], L2: ["mobile", "dobOrApproxAge", "sex"], L3: ["identityDocument", "mobileVerified", "dob"], L4: ["address", "emergencyContact"] },
    workflows: {
      // Retail OTC sale: no patient needed at all.
      retail_otc: { patientRequired: false },
      prescription_dispense: { patientRequired: true, requiredLevel: "L1" },
      emergency: STANDARD_WORKFLOWS.emergency!,
    },
  },
  lab: {
    vertical: "lab", defaultWorkflow: "standard",
    // Reference ranges depend on age and sex: both are needed even for a quick registration.
    levels: { L1: ["name", "sex", "dobOrApproxAge"], L2: ["dob", "mobile"], L3: ["identityDocument", "mobileVerified"], L4: ["address", "emergencyContact"] },
    workflows: { ...STANDARD_WORKFLOWS },
  },
  radiology: {
    vertical: "radiology", defaultWorkflow: "standard",
    // Study identity (DICOM patient name, birth date, sex) needs a real date of birth at L1: an approximate age is not enough.
    levels: { L1: ["name", "dob", "sex"], L2: ["mobile"], L3: ["identityDocument", "mobileVerified"], L4: ["address", "emergencyContact"] },
    workflows: { ...STANDARD_WORKFLOWS },
  },
  hospital: {
    vertical: "hospital", defaultWorkflow: "standard",
    levels: { L1: ["name", "sex", "dobOrApproxAge"], L2: ["dob", "mobile"], L3: ["identityDocument", "mobileVerified"], L4: ["address", "emergencyContact"] },
    workflows: { ...STANDARD_WORKFLOWS },
  },
  kiorex: {
    vertical: "kiorex", defaultWorkflow: "standard",
    levels: { L1: ["name", "mobile"], L2: ["dob", "sex"], L3: ["identityDocument", "mobileVerified"], L4: ["address", "emergencyContact"] },
    workflows: { ...STANDARD_WORKFLOWS },
  },
};

/**
 * Assesses a record against a vertical policy and workflow.
 * `blocking` = the workflow cannot proceed. It is false when no patient is required, and ALWAYS false for `neverBlocking` workflows (emergency).
 * `provisional` = a patient is needed but the requirement is not yet met and the workflow allows proceeding anyway.
 */
export function assessCompleteness(record: CompletenessRecord, policy: VerticalOnboardingPolicy, workflow?: string): CompletenessAssessment {
  let level: AchievedLevel = "NONE";
  for (const l of LEVEL_ORDER) {
    if (missing(record, cumulative(policy, l)).length === 0) level = l; else break;
  }
  const missingFor = {
    L2: missing(record, cumulative(policy, "L2")),
    L3: missing(record, cumulative(policy, "L3")),
    L4: missing(record, cumulative(policy, "L4")),
  };
  const rule: WorkflowRule = policy.workflows[workflow ?? policy.defaultWorkflow] ?? policy.workflows[policy.defaultWorkflow] ?? { patientRequired: true };
  if (!rule.patientRequired) return { level, missingFor, missingRequired: [], blocking: false, provisional: false };
  const need = rule.requiredFields ?? cumulative(policy, rule.requiredLevel ?? "L1");
  const missingRequired = missing(record, need);
  const unmet = missingRequired.length > 0;
  if (rule.neverBlocking) return { level, missingFor, missingRequired, blocking: false, provisional: unmet };
  return { level, missingFor, missingRequired, blocking: unmet, provisional: false };
}
