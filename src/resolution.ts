import type { MatchOutcome } from "./matching.js";
import type { IdentityAssuranceLevel } from "./assurance.js";
import { assuranceRank } from "./assurance.js";

/*
 * Identity resolution pipeline states (EMPI programme).
 * Probabilistic match scores NEVER alone authorize cross-provider linking or clinical access.
 */

export type IdentityResolutionState =
  | "NO_MATCH"
  | "POSSIBLE_MATCH"
  | "STRONG_MATCH_CANDIDATE"
  | "ADDITIONAL_VERIFICATION_REQUIRED"
  | "CONFLICT_DETECTED"
  | "HUMAN_REVIEW_REQUIRED"
  | "VERIFIED_MATCH"
  | "LINK_AUTHORIZED"
  | "LINKED"
  | "LINK_REJECTED"
  | "PROVISIONAL_IDENTITY";

export interface LinkingAuthorizationInput {
  matchOutcome: MatchOutcome;
  /** Mapped resolution state after evidence evaluation. */
  resolutionState: IdentityResolutionState;
  assurance: IdentityAssuranceLevel;
  /** Explicit actor authorization for this link (staff confirm, patient confirm, maker-checker). */
  linkingAuthorized: boolean;
  /** Lawful purpose + market + org policy allow central matching. */
  centralMatchingPermitted: boolean;
  /** Separate clinical-access grant — must stay false here; this gate only covers identity link. */
  clinicalAccessRequested?: boolean;
}

export interface LinkingAuthorizationResult {
  mayCreateProviderPatientLink: boolean;
  mayGrantClinicalAccess: boolean;
  state: IdentityResolutionState;
  blockers: string[];
}

/** Map matcher outcomes into resolution states (before human / assurance gates). */
export function resolutionStateFromMatch(outcome: MatchOutcome): IdentityResolutionState {
  switch (outcome) {
    case "NO_MATCH":
      return "NO_MATCH";
    case "INSUFFICIENT_INFO":
      return "ADDITIONAL_VERIFICATION_REQUIRED";
    case "POSSIBLE_MATCH":
      return "POSSIBLE_MATCH";
    case "CONFLICT":
      return "CONFLICT_DETECTED";
    case "VERIFIED_EXISTING":
      return "VERIFIED_MATCH";
    default:
      return "HUMAN_REVIEW_REQUIRED";
  }
}

/**
 * Hard gate: a probabilistic POSSIBLE_MATCH can never create a cross-provider link
 * without additional verification + explicit linking authorization.
 * Clinical access is ALWAYS denied by this function (separate authorization domain).
 */
export function evaluateLinkingAuthorization(input: LinkingAuthorizationInput): LinkingAuthorizationResult {
  const blockers: string[] = [];
  let state = input.resolutionState;

  if (input.clinicalAccessRequested) {
    blockers.push("clinical_access_requires_separate_authorization");
  }
  if (!input.centralMatchingPermitted) {
    blockers.push("central_matching_not_permitted");
  }
  if (state === "CONFLICT_DETECTED") {
    blockers.push("identity_conflict");
    state = "CONFLICT_DETECTED";
  }
  if (state === "POSSIBLE_MATCH" || state === "STRONG_MATCH_CANDIDATE") {
    blockers.push("probabilistic_match_insufficient");
    if (assuranceRank(input.assurance) < assuranceRank("IA3")) {
      blockers.push("assurance_below_ia3");
      state = "ADDITIONAL_VERIFICATION_REQUIRED";
    } else {
      state = "HUMAN_REVIEW_REQUIRED";
    }
  }
  if (state === "VERIFIED_MATCH" && assuranceRank(input.assurance) < assuranceRank("IA3")) {
    // Strong identifier match in data ≠ verified holder; require IA3 for cross-provider link.
    blockers.push("verified_match_requires_ia3_for_cross_provider_link");
    state = "ADDITIONAL_VERIFICATION_REQUIRED";
  }
  if (!input.linkingAuthorized) {
    blockers.push("linking_not_authorized");
  }

  const mayCreateProviderPatientLink =
    blockers.filter((b) => b !== "clinical_access_requires_separate_authorization").length === 0 &&
    (state === "VERIFIED_MATCH" || state === "LINK_AUTHORIZED") &&
    input.linkingAuthorized &&
    input.centralMatchingPermitted;

  return {
    mayCreateProviderPatientLink,
    mayGrantClinicalAccess: false,
    state: mayCreateProviderPatientLink ? "LINK_AUTHORIZED" : state,
    blockers,
  };
}
