import { ageInYears, dateAtAge, daysBetween, parseIsoDate, todayParts } from "./dates.js";
import { getCountryAdapter } from "./countries.js";
import { IdentityError, toDate, type NowInput } from "./util.js";

export const RELATIONSHIP_TYPES = ["PARENT", "LEGAL_GUARDIAN", "CAREGIVER", "SPOUSE", "CHILD", "REPRESENTATIVE", "EMERGENCY_CONTACT", "PRESCRIPTION_COLLECTOR"] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

/** Roles a person can play inside one interaction (a visit, an order, a booking). */
export const INTERACTION_ROLES = ["PATIENT", "BOOKING_INITIATOR", "PAYER", "GUARDIAN", "CAREGIVER", "EMERGENCY_CONTACT", "PRESCRIPTION_COLLECTOR", "DELIVERY_RECIPIENT"] as const;
export type InteractionRole = (typeof INTERACTION_ROLES)[number];

/** What a related person may do on the patient's behalf. Nothing is implied by the relationship type: scopes are explicit grants. */
export const DELEGATION_SCOPES = ["BOOK_APPOINTMENTS", "VIEW_RECORDS", "GIVE_CONSENT", "PAY", "COLLECT_PRESCRIPTION", "RECEIVE_RESULTS", "RECEIVE_DELIVERY", "CONTACT_IN_EMERGENCY"] as const;
export type DelegationScope = (typeof DELEGATION_SCOPES)[number];

export interface ScopeGrant {
  scope: DelegationScope;
  /** ISO timestamp or date. Absent = no expiry. */
  expiresAt?: string;
}

export interface Relationship {
  type: RelationshipType;
  /** Opaque id of the patient on whose behalf someone may act. */
  patientId: string;
  /** Opaque id of the person who may act. */
  relatedPersonId: string;
  grants: ScopeGrant[];
  startsAt?: string;
  endsAt?: string;
  revokedAt?: string;
}

export type CanActForCode = "OK" | "REVOKED" | "NOT_STARTED" | "ENDED" | "SCOPE_NOT_GRANTED" | "SCOPE_EXPIRED" | "INVALID_RELATIONSHIP";
export interface CanActForResult { allowed: boolean; code: CanActForCode }

function ms(v: string): number | null {
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

/** Can `relationship.relatedPersonId` perform `scope` for the patient at `now`? Deny by default; expired or revoked grants never allow. */
export function canActFor(relationship: Relationship, scope: DelegationScope, now: NowInput): CanActForResult {
  const t = toDate(now).getTime();
  if (!(RELATIONSHIP_TYPES as readonly string[]).includes(relationship.type) || !relationship.patientId || !relationship.relatedPersonId) return { allowed: false, code: "INVALID_RELATIONSHIP" };
  if (relationship.revokedAt) { const r = ms(relationship.revokedAt); if (r === null || r <= t) return { allowed: false, code: "REVOKED" }; }
  if (relationship.startsAt) { const s = ms(relationship.startsAt); if (s === null || s > t) return { allowed: false, code: "NOT_STARTED" }; }
  if (relationship.endsAt) { const e = ms(relationship.endsAt); if (e === null || e <= t) return { allowed: false, code: "ENDED" }; }
  const grants = relationship.grants.filter((g) => g.scope === scope);
  if (grants.length === 0) return { allowed: false, code: "SCOPE_NOT_GRANTED" };
  const live = grants.some((g) => { if (!g.expiresAt) return true; const e = ms(g.expiresAt); return e !== null && e > t; });
  return live ? { allowed: true, code: "OK" } : { allowed: false, code: "SCOPE_EXPIRED" };
}

/** Age of majority used when no country adapter is given. */
export const DEFAULT_AGE_OF_MAJORITY = 18;

/** True when under the age of majority; null when the date of birth is missing or invalid (unknown is not "adult"). */
export function isMinor(dob: string | null | undefined, now: NowInput, ageOfMajority: number = DEFAULT_AGE_OF_MAJORITY): boolean | null {
  const age = ageInYears(dob, now);
  return age === null ? null : age < ageOfMajority;
}

/** `isMinor` using the country adapter's age of majority (EG = 18). Unknown country: null, never a guess. */
export function isMinorForCountry(dob: string | null | undefined, now: NowInput, country: string): boolean | null {
  const a = getCountryAdapter(country);
  return a ? isMinor(dob, now, a.ageOfMajority) : null;
}

export interface DependentTransition {
  /** True when the person has reached the age of majority at `now` (the dependent -> adult transition is due or past). */
  due: boolean;
  /** Date the age of majority is reached (YYYY-MM-DD). */
  transitionDate: string;
  /** Days from today to the transition (negative = already passed). */
  daysUntil: number;
}

/** When does a dependent become an adult: guardian access must be reviewed on `transitionDate`. Null for an invalid dob. */
export function dependentTransitionDue(dob: string | null | undefined, now: NowInput, ageOfMajority: number = DEFAULT_AGE_OF_MAJORITY): DependentTransition | null {
  if (!parseIsoDate(dob)) return null;
  if (!Number.isInteger(ageOfMajority) || ageOfMajority <= 0) throw new IdentityError("AGE_OF_MAJORITY_INVALID");
  const transitionDate = dateAtAge(dob!, ageOfMajority);
  const t = parseIsoDate(transitionDate)!;
  const daysUntil = daysBetween(todayParts(now), t);
  return { due: daysUntil <= 0, transitionDate, daysUntil };
}
