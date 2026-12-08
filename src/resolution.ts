import type { MatchOutcome } from "./matching.js";
import type { IdentityAssuranceLevel } from "./assurance.js";
import { assuranceRank } from "./assurance.js";

/*
 * Identity resolution pipeline states (EMPI programme).
 * Probabilistic match scores NEVER alone authorize cross-provider linking or clinical access.
 * Caller-supplied LINK_AUTHORIZED / LINKED states are ignored — state is derived from matchOutcome + gates.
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

/** States that may appear on an input claim; LINK_AUTHORIZED/LINKED are never trusted from the caller. */
export type ClaimedResolutionState = Exclude<IdentityResolutionState, "LINK_AUTHORIZED" | "LINKED">;

export interface LinkingAuthorizationInput {
  matchOutcome: MatchOutcome;
  /**
   * Optional claimed state for diagnostics only. Authoritative state is always
   * `resolutionStateFromMatch(matchOutcome)` before gates. Supplying LINK_AUTHORIZED is ignored.
   */
  resolutionState?: IdentityResolutionState;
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

/** Minimum assurance for any cross-provider provider↔patient link. */
export const MIN_LINK_ASSURANCE: IdentityAssuranceLevel = "IA3";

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
 * Hard gate for creating a provider-local ↔ master identity link.
 * - Conflict always blocks.
 * - Probabilistic matches never link without additional verification path (still blocked here).
 * - Caller cannot bypass by claiming LINK_AUTHORIZED.
 * - Every linkable path requires ≥ IA3.
 * - Clinical access is ALWAYS denied by this function.
 */
export function evaluateLinkingAuthorization(input: LinkingAuthorizationInput): LinkingAuthorizationResult {
  const blockers: string[] = [];
  // Derive from match evidence only — never trust caller-supplied terminal link states.
  let state = resolutionStateFromMatch(input.matchOutcome);
  if (
    input.resolutionState === "LINK_AUTHORIZED" ||
    input.resolutionState === "LINKED"
  ) {
    blockers.push("caller_supplied_link_state_ignored");
  }

  if (input.clinicalAccessRequested) {
    blockers.push("clinical_access_requires_separate_authorization");
  }
  if (!input.centralMatchingPermitted) {
    blockers.push("central_matching_not_permitted");
  }

  if (input.matchOutcome === "CONFLICT" || state === "CONFLICT_DETECTED") {
    blockers.push("identity_conflict");
    state = "CONFLICT_DETECTED";
  }

  if (state === "POSSIBLE_MATCH" || state === "STRONG_MATCH_CANDIDATE") {
    blockers.push("probabilistic_match_insufficient");
    if (assuranceRank(input.assurance) < assuranceRank(MIN_LINK_ASSURANCE)) {
      blockers.push("assurance_below_ia3");
      state = "ADDITIONAL_VERIFICATION_REQUIRED";
    } else {
      state = "HUMAN_REVIEW_REQUIRED";
    }
  }

  if (state === "NO_MATCH" || state === "ADDITIONAL_VERIFICATION_REQUIRED" || state === "PROVISIONAL_IDENTITY") {
    blockers.push("no_verified_match");
  }

  if (state === "HUMAN_REVIEW_REQUIRED") {
    blockers.push("human_review_required");
  }

  if (state === "VERIFIED_MATCH" && assuranceRank(input.assurance) < assuranceRank(MIN_LINK_ASSURANCE)) {
    blockers.push("verified_match_requires_ia3_for_cross_provider_link");
    state = "ADDITIONAL_VERIFICATION_REQUIRED";
  }

  if (!input.linkingAuthorized) {
    blockers.push("linking_not_authorized");
  }

  const linkBlockers = blockers.filter((b) => b !== "clinical_access_requires_separate_authorization" && b !== "caller_supplied_link_state_ignored");
  const mayCreateProviderPatientLink =
    linkBlockers.length === 0 &&
    state === "VERIFIED_MATCH" &&
    input.linkingAuthorized &&
    input.centralMatchingPermitted &&
    assuranceRank(input.assurance) >= assuranceRank(MIN_LINK_ASSURANCE);

  return {
    mayCreateProviderPatientLink,
    mayGrantClinicalAccess: false,
    state: mayCreateProviderPatientLink ? "LINK_AUTHORIZED" : state,
    blockers,
  };
}
