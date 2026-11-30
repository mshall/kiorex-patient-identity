import { toAsciiDigits } from "./digits.js";
import { IdentityError } from "./util.js";

/*
 * Minimal-PII integration events. Every field is an opaque id, a code, a number, a count or a timestamp.
 * No names, phones, national ids, dates of birth, addresses or e-mail addresses: consumers look the person up by opaque id
 * through an authorised API. `assertNoPii` is a guard against mistakes, not a classifier: it cannot find a Latin name.
 */

export const EVENT_VERSION = 1 as const;

export interface EventBase {
  eventId: string;
  eventType: EventType;
  eventVersion: 1;
  /** ISO 8601 timestamp supplied by the caller. */
  occurredAt: string;
  tenantId: string;
  correlationId: string;
}

export interface EventPayloads {
  PatientRegistrationStarted: { registrationId: string; branchId: string; channel: string };
  PatientRegistrationCompleted: { registrationId: string; patientId: string; level: string; channel: string };
  PatientRegistrationFailed: { registrationId: string; reasonCode: string };
  PatientIdentityCreated: { patientId: string; identityLevel: string };
  PatientIdentityVerified: { patientId: string; method: string; identityLevel: string };
  PatientIdentityMatched: { patientId: string; candidatePatientId: string; outcome: string; score: number };
  PatientIdentityConflictDetected: { patientId: string; otherPatientId: string; conflictCodes: string[] };
  PatientProfileUpdated: { patientId: string; changedFields: string[] };
  PatientRecordLinked: { patientId: string; linkedRecordType: string; linkedRecordId: string };
  PatientIdentityMerged: { survivorPatientId: string; mergedPatientId: string; mergeId: string };
  PatientConsentGranted: { patientId: string; consentId: string; purposeCode: string; scopeCode: string };
  PatientConsentRevoked: { patientId: string; consentId: string; purposeCode: string };
  PatientRelationshipCreated: { patientId: string; relatedPersonId: string; relationshipType: string };
  PatientMigrationCompleted: { migrationId: string; created: number; skipped: number; review: number; conflicts: number; invalid: number };
  HealthPassportRedeemed: { subjectRef: string; jti: string; purpose: string; providerTenantId: string };
}

export type EventType = keyof EventPayloads;
export type PatientEvent<T extends EventType = EventType> = EventBase & { eventType: T } & EventPayloads[T];

/** Minimal JSON-schema-like description per event (required keys and primitive kinds), for contract docs and consumers. */
export interface EventSchema { type: "object"; required: string[]; properties: Record<string, { type: "string" | "number" | "array"; items?: { type: "string" } }>; additionalProperties: false }

const S = { type: "string" as const };
const N = { type: "number" as const };
const A = { type: "array" as const, items: { type: "string" as const } };

const PAYLOAD_SHAPES: Record<EventType, Record<string, { type: "string" | "number" | "array"; items?: { type: "string" } }>> = {
  PatientRegistrationStarted: { registrationId: S, branchId: S, channel: S },
  PatientRegistrationCompleted: { registrationId: S, patientId: S, level: S, channel: S },
  PatientRegistrationFailed: { registrationId: S, reasonCode: S },
  PatientIdentityCreated: { patientId: S, identityLevel: S },
  PatientIdentityVerified: { patientId: S, method: S, identityLevel: S },
  PatientIdentityMatched: { patientId: S, candidatePatientId: S, outcome: S, score: N },
  PatientIdentityConflictDetected: { patientId: S, otherPatientId: S, conflictCodes: A },
  PatientProfileUpdated: { patientId: S, changedFields: A },
  PatientRecordLinked: { patientId: S, linkedRecordType: S, linkedRecordId: S },
  PatientIdentityMerged: { survivorPatientId: S, mergedPatientId: S, mergeId: S },
  PatientConsentGranted: { patientId: S, consentId: S, purposeCode: S, scopeCode: S },
  PatientConsentRevoked: { patientId: S, consentId: S, purposeCode: S },
  PatientRelationshipCreated: { patientId: S, relatedPersonId: S, relationshipType: S },
  PatientMigrationCompleted: { migrationId: S, created: N, skipped: N, review: N, conflicts: N, invalid: N },
  HealthPassportRedeemed: { subjectRef: S, jti: S, purpose: S, providerTenantId: S },
};

export const EVENT_TYPES = Object.keys(PAYLOAD_SHAPES) as EventType[];

const BASE_SHAPE = { eventId: S, eventType: S, eventVersion: N, occurredAt: S, tenantId: S, correlationId: S };

export const EVENT_SCHEMAS: Record<EventType, EventSchema> = Object.fromEntries(
  EVENT_TYPES.map((t) => {
    const properties = { ...BASE_SHAPE, ...PAYLOAD_SHAPES[t] };
    return [t, { type: "object", required: Object.keys(properties), properties, additionalProperties: false } satisfies EventSchema];
  }),
) as unknown as Record<EventType, EventSchema>;

// ---------------------------------------------------------------------------------------------------------------------------
// PII guard
// ---------------------------------------------------------------------------------------------------------------------------

const FORBIDDEN_KEYS = new Set([
  "name", "namear", "nameen", "fullname", "firstname", "lastname", "previousnames", "mobile", "mobilee164", "phone", "phonenumber", "telephone",
  "nationalid", "nid", "passport", "passportno", "dob", "birthdate", "dateofbirth", "address", "street", "email", "mail",
]);
const ARABIC_RE = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// Digit runs standing alone (not inside a word, UUID or hyphenated id): Egyptian National ID or Egyptian mobile in any common form.
const NID_RE = /(?<![\w-])[23]\d{13}(?![\w-])/;
const PHONE_RE = /(?<![\w-])(?:\+?20|0020|0)?1[0125]\d{8}(?![\w-])/;

function looksLikePii(raw: string): boolean {
  if (ARABIC_RE.test(raw) || EMAIL_RE.test(raw)) return true;
  const s = toAsciiDigits(raw);
  if (NID_RE.test(s) || PHONE_RE.test(s)) return true;
  // spaced or dashed digit groups: "010 1234 5678"
  const squeezed = s.replace(/(?<=\d)[ .\-](?=\d)/g, "");
  return squeezed !== s && (NID_RE.test(squeezed) || PHONE_RE.test(squeezed));
}

/**
 * Throws IdentityError (code PII_KEY or PII_VALUE) when a payload contains a forbidden key name, an Arabic letter, an e-mail, or
 * something shaped like an Egyptian National ID or mobile number. The error carries only the code: the path of the offender is
 * in `paths` (keys only), never its value.
 */
export function assertNoPii(payload: unknown): void {
  const bad: { code: "PII_KEY" | "PII_VALUE"; path: string } | null = scan(payload, "$");
  if (bad) {
    const e = new IdentityError(bad.code) as IdentityError & { paths: string[] };
    e.paths = [bad.path];
    throw e;
  }
}

function scan(v: unknown, path: string): { code: "PII_KEY" | "PII_VALUE"; path: string } | null {
  if (typeof v === "string") return looksLikePii(v) ? { code: "PII_VALUE", path } : null;
  if (typeof v === "number") return looksLikePii(String(Math.trunc(Math.abs(v)))) ? { code: "PII_VALUE", path } : null;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) { const r = scan(v[i], `${path}[${i}]`); if (r) return r; }
    return null;
  }
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase())) return { code: "PII_KEY", path: `${path}.${k}` };
      if (looksLikePii(k)) return { code: "PII_KEY", path: `${path}.<key>` };
      const r = scan(val, `${path}.${k}`);
      if (r) return r;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------------------------------------

export interface EventEnvelopeInput { eventId: string; occurredAt: string; tenantId: string; correlationId: string }

/**
 * Builds one event: validates required fields and primitive kinds against EVENT_SCHEMAS, rejects unknown fields, stamps
 * `eventVersion: 1`, and runs `assertNoPii` on the result.
 */
export function buildEvent<T extends EventType>(type: T, envelope: EventEnvelopeInput, payload: EventPayloads[T]): PatientEvent<T> {
  if (!(type in PAYLOAD_SHAPES)) throw new IdentityError("EVENT_TYPE_UNKNOWN");
  const event = { eventId: envelope.eventId, eventType: type, eventVersion: EVENT_VERSION, occurredAt: envelope.occurredAt, tenantId: envelope.tenantId, correlationId: envelope.correlationId, ...payload } as Record<string, unknown>;
  const schema = EVENT_SCHEMAS[type];
  for (const key of schema.required) {
    const spec = schema.properties[key]!;
    const val = event[key];
    const ok = spec.type === "array" ? Array.isArray(val) && val.every((x) => typeof x === "string") : spec.type === "number" ? typeof val === "number" && Number.isFinite(val) : typeof val === "string" && val.length > 0;
    if (!ok) throw new IdentityError("EVENT_FIELD_INVALID");
  }
  for (const key of Object.keys(event)) if (!(key in schema.properties)) throw new IdentityError("EVENT_FIELD_UNKNOWN");
  if (Number.isNaN(Date.parse(envelope.occurredAt))) throw new IdentityError("EVENT_FIELD_INVALID");
  assertNoPii(event);
  return event as unknown as PatientEvent<T>;
}

type Builders = { [K in EventType]: (envelope: EventEnvelopeInput, payload: EventPayloads[K]) => PatientEvent<K> };

/** One builder per event type: `eventBuilders.PatientIdentityCreated(envelope, payload)`. */
export const eventBuilders = Object.fromEntries(
  EVENT_TYPES.map((t) => [t, (envelope: EventEnvelopeInput, payload: never) => buildEvent(t, envelope, payload)]),
) as unknown as Builders;
