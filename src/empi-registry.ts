/**
 * Persistent EMPI orchestration contracts (framework-independent).
 * Products implement EmpiPersistence with their database; this module
 * enforces identity invariants before any clinical access is granted.
 *
 * Linking never grants clinical access — that remains a product concern
 * after LINKED state is reached with sufficient assurance.
 */
import { generateKupid, isKupid } from "./kupid.js";
import {
  evaluateLinkingAuthorization,
  type IdentityResolutionState,
  type LinkingAuthorizationInput,
} from "./resolution.js";
import type { IdentityAssuranceLevel } from "./assurance.js";
import type { MatchOutcome } from "./matching.js";

export type EmpiMasterRecord = {
  kupid: string;
  createdAt: string;
  status: "ACTIVE" | "MERGED" | "SUSPENDED";
  mergedIntoKupid?: string;
};

export type EmpiProviderLocalMapping = {
  mappingId: string;
  kupid: string;
  orgRef: string;
  localPatientRef: string;
  status: "ACTIVE" | "REVOKED" | "SUSPENDED";
  linkedAt: string;
  assuranceAtLink: IdentityAssuranceLevel;
  matchOutcome: MatchOutcome;
  resolutionState: IdentityResolutionState;
};

export type EmpiDocumentBinding = {
  documentId: string;
  kupid: string;
  namespace: string;
  documentType: string;
  /** Blind index / hashed value — never raw national ID in this layer. */
  valueBlindIndex: string;
  issuingCountry?: string;
  validUntil?: string;
  revokedAt?: string;
};

export type EmpiChallenge = {
  challengeId: string;
  kupid: string;
  orgRef: string;
  purpose: string;
  audience: string;
  expiresAt: string;
  consumedAt?: string;
  revokedAt?: string;
};

/** Product-owned durable store. All methods must be transactional where noted. */
export interface EmpiPersistence {
  getMaster(kupid: string): Promise<EmpiMasterRecord | null>;
  insertMaster(row: EmpiMasterRecord): Promise<void>;
  /** Exactly one ACTIVE mapping per (orgRef, localPatientRef). */
  getActiveMapping(orgRef: string, localPatientRef: string): Promise<EmpiProviderLocalMapping | null>;
  insertMapping(row: EmpiProviderLocalMapping): Promise<void>;
  listMappingsForKupid(kupid: string): Promise<EmpiProviderLocalMapping[]>;
  suspendMapping(mappingId: string, at: string): Promise<void>;
  getDocument(namespace: string, valueBlindIndex: string): Promise<EmpiDocumentBinding | null>;
  insertDocument(row: EmpiDocumentBinding): Promise<void>;
  getChallenge(challengeId: string): Promise<EmpiChallenge | null>;
  insertChallenge(row: EmpiChallenge): Promise<void>;
  /** Atomic consume: returns false if already consumed/expired/revoked. */
  consumeChallenge(challengeId: string, at: string): Promise<boolean>;
  /** Merge lineage: source → survivor; source status MERGED. */
  markMerged(source: string, survivor: string, at: string): Promise<void>;
}

export class EmpiInvariantError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EmpiInvariantError";
    this.code = code;
  }
}

/** In-memory store for fixture tests — not for production. */
export class InMemoryEmpiPersistence implements EmpiPersistence {
  masters = new Map<string, EmpiMasterRecord>();
  mappings = new Map<string, EmpiProviderLocalMapping>();
  documents = new Map<string, EmpiDocumentBinding>();
  challenges = new Map<string, EmpiChallenge>();

  async getMaster(kupid: string) {
    return this.masters.get(kupid) ?? null;
  }
  async insertMaster(row: EmpiMasterRecord) {
    if (this.masters.has(row.kupid)) throw new EmpiInvariantError("MASTER_EXISTS", "duplicate kupid");
    this.masters.set(row.kupid, row);
  }
  async getActiveMapping(orgRef: string, localPatientRef: string) {
    for (const m of this.mappings.values()) {
      if (m.orgRef === orgRef && m.localPatientRef === localPatientRef && m.status === "ACTIVE") return m;
    }
    return null;
  }
  async insertMapping(row: EmpiProviderLocalMapping) {
    const existing = await this.getActiveMapping(row.orgRef, row.localPatientRef);
    if (existing) throw new EmpiInvariantError("LOCAL_ALREADY_MAPPED", "active mapping exists");
    this.mappings.set(row.mappingId, row);
  }
  async listMappingsForKupid(kupid: string) {
    return [...this.mappings.values()].filter((m) => m.kupid === kupid);
  }
  async suspendMapping(mappingId: string, _at: string) {
    const m = this.mappings.get(mappingId);
    if (!m) throw new EmpiInvariantError("MAPPING_NOT_FOUND", "mapping missing");
    this.mappings.set(mappingId, { ...m, status: "SUSPENDED" });
  }
  async getDocument(namespace: string, valueBlindIndex: string) {
    return this.documents.get(`${namespace}\0${valueBlindIndex}`) ?? null;
  }
  async insertDocument(row: EmpiDocumentBinding) {
    this.documents.set(`${row.namespace}\0${row.valueBlindIndex}`, row);
  }
  async getChallenge(challengeId: string) {
    return this.challenges.get(challengeId) ?? null;
  }
  async insertChallenge(row: EmpiChallenge) {
    this.challenges.set(row.challengeId, row);
  }
  async consumeChallenge(challengeId: string, at: string) {
    const ch = this.challenges.get(challengeId);
    if (!ch || ch.consumedAt || ch.revokedAt || ch.expiresAt <= at) return false;
    this.challenges.set(challengeId, { ...ch, consumedAt: at });
    return true;
  }
  async markMerged(source: string, survivor: string, _at: string) {
    const src = this.masters.get(source);
    if (!src) throw new EmpiInvariantError("MASTER_NOT_FOUND", "source missing");
    this.masters.set(source, { ...src, status: "MERGED", mergedIntoKupid: survivor });
  }
}

export class EmpiRegistry {
  constructor(private readonly store: EmpiPersistence) {}

  async createMaster(at: string): Promise<EmpiMasterRecord> {
    const kupid = generateKupid();
    const row: EmpiMasterRecord = { kupid, createdAt: at, status: "ACTIVE" };
    await this.store.insertMaster(row);
    return row;
  }

  /**
   * Link a provider-local record to a master identity after authorization gates pass.
   * Does not grant clinical access.
   */
  async linkLocal(input: {
    kupid: string;
    orgRef: string;
    localPatientRef: string;
    mappingId: string;
    at: string;
    auth: LinkingAuthorizationInput;
  }): Promise<EmpiProviderLocalMapping> {
    if (!isKupid(input.kupid)) throw new EmpiInvariantError("INVALID_KUPID", "kupid invalid");
    const master = await this.store.getMaster(input.kupid);
    if (!master || master.status !== "ACTIVE") {
      throw new EmpiInvariantError("MASTER_NOT_ACTIVE", "master identity missing or not active");
    }
    const gate = evaluateLinkingAuthorization(input.auth);
    if (!gate.mayCreateProviderPatientLink) {
      throw new EmpiInvariantError("LINK_NOT_AUTHORIZED", gate.blockers.join(",") || "link blocked");
    }
    if (gate.mayGrantClinicalAccess) {
      throw new EmpiInvariantError("CLINICAL_ACCESS_LEAK", "linking must never grant clinical access");
    }
    const existing = await this.store.getActiveMapping(input.orgRef, input.localPatientRef);
    if (existing) {
      if (existing.kupid === input.kupid) return existing;
      throw new EmpiInvariantError(
        "LOCAL_ALREADY_MAPPED",
        "one active master mapping per provider-local record",
      );
    }
    const row: EmpiProviderLocalMapping = {
      mappingId: input.mappingId,
      kupid: input.kupid,
      orgRef: input.orgRef,
      localPatientRef: input.localPatientRef,
      status: "ACTIVE",
      linkedAt: input.at,
      assuranceAtLink: input.auth.assurance,
      matchOutcome: input.auth.matchOutcome,
      resolutionState: gate.state,
    };
    await this.store.insertMapping(row);
    return row;
  }

  async bindAuthoritativeDocument(row: EmpiDocumentBinding): Promise<EmpiDocumentBinding> {
    if (!isKupid(row.kupid)) throw new EmpiInvariantError("INVALID_KUPID", "kupid invalid");
    const prior = await this.store.getDocument(row.namespace, row.valueBlindIndex);
    if (prior && prior.kupid !== row.kupid && !prior.revokedAt) {
      throw new EmpiInvariantError(
        "DOCUMENT_CONFLICT",
        "authoritative document already bound to another master",
      );
    }
    if (prior && prior.kupid === row.kupid) return prior;
    await this.store.insertDocument(row);
    return row;
  }

  async consumeIdentityChallenge(challengeId: string, at: string): Promise<EmpiChallenge> {
    const ch = await this.store.getChallenge(challengeId);
    if (!ch) throw new EmpiInvariantError("CHALLENGE_NOT_FOUND", "challenge missing");
    if (ch.revokedAt) throw new EmpiInvariantError("CHALLENGE_REVOKED", "challenge revoked");
    if (ch.consumedAt) throw new EmpiInvariantError("CHALLENGE_CONSUMED", "challenge already used");
    if (ch.expiresAt <= at) throw new EmpiInvariantError("CHALLENGE_EXPIRED", "challenge expired");
    const ok = await this.store.consumeChallenge(challengeId, at);
    if (!ok) throw new EmpiInvariantError("CHALLENGE_RACE", "challenge consume lost race");
    return { ...ch, consumedAt: at };
  }

  /**
   * Soft-merge lineage only. Products must reconcile clinical/financial domains separately.
   */
  async mergeMasters(source: string, survivor: string, at: string): Promise<void> {
    if (source === survivor) throw new EmpiInvariantError("MERGE_SAME", "cannot merge identity into itself");
    const src = await this.store.getMaster(source);
    const dst = await this.store.getMaster(survivor);
    if (!src || src.status !== "ACTIVE") throw new EmpiInvariantError("MERGE_SOURCE_INACTIVE", "source not active");
    if (!dst || dst.status !== "ACTIVE") throw new EmpiInvariantError("MERGE_SURVIVOR_INACTIVE", "survivor not active");
    await this.store.markMerged(source, survivor, at);
  }
}
