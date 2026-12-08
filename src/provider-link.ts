/*
 * Provider-local patient identity mapping types (pure domain contracts).
 * Persistence and clinical SoR remain in each product database.
 */

import type { IdentityAssuranceLevel } from "./assurance.js";
import type { IdentityResolutionState } from "./resolution.js";

export type ProviderProduct =
  | "CLINIC"
  | "DENTAL"
  | "PHARMACY"
  | "LAB"
  | "RADIOLOGY"
  | "NURSE"
  | "SURGICAL"
  | "OTHER";

export type ProviderPatientLinkStatus =
  | "UNLINKED"
  | "PROVISIONAL"
  | "PENDING_VERIFICATION"
  | "LINKED"
  | "SUSPENDED"
  | "REVOKED"
  | "MERGED_AWAY";

export interface ProviderLocalPatientRef {
  organizationId: string;
  product: ProviderProduct;
  /** Organization-owned local patient id / MRN. */
  localPatientId: string;
  /** Optional historical / imported identifiers. */
  aliases?: string[];
  externalSystem?: string;
  externalId?: string;
}

export interface ProviderPatientLink {
  /** Internal master id (KUPID). Never required in provider APIs. */
  kupid: string;
  local: ProviderLocalPatientRef;
  /** Pairwise scoped ref (`kxpl_` or Passport `kxpr_`) when issued. */
  scopedPatientRef?: string;
  status: ProviderPatientLinkStatus;
  assurance: IdentityAssuranceLevel;
  resolutionState: IdentityResolutionState;
  linkedAt?: string;
  revokedAt?: string;
  /** Provenance only — codes, not PHI. */
  source: "registration" | "passport_qr" | "patient_claim" | "staff_link" | "migration" | "merge";
  policyVersion?: string;
}

export interface IdentityMergeRecord {
  survivingKupid: string;
  retiredKupids: string[];
  approvedBy: string;
  approvedAt: string;
  evidenceRefs: string[];
  /** Historical identifiers preserved; never deleted solely because of merge. */
  preservedLocalRefs: ProviderLocalPatientRef[];
}

export interface IdentityUnlinkRecord {
  kupid: string;
  local: ProviderLocalPatientRef;
  reason: "incorrect_link" | "dispute" | "consent_withdrawal" | "fraud" | "admin_correction";
  suspendedAt: string;
  unlinkedAt?: string;
  incidentId?: string;
}
