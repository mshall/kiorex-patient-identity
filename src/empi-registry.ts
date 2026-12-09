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
import { assuranceRank, type AssuranceAssessment, type IdentityAssuranceLevel } from "./assurance.js";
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
  revokedAt?: string;
  revokeReason?: string;
  revokedBy?: string;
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

export type EmpiMergeApproval = { operatorRef: string; approverRef: string; reason: string };

export type EmpiMergeLineage = {
  mergeId: string;
  sourceKupid: string;
  survivorKupid: string;
  at: string;
  operatorRef: string;
  approverRef: string;
  reason: string;
  undoneAt?: string;
  undoneBy?: string;
  undoReason?: string;
};

/** Audit entries carry opaque refs only: never names, phones or national ids. */
export type EmpiAuditEntry = {
  at: string;
  action: string;
  kupid?: string;
  refId?: string;
  operatorRef?: string;
  approverRef?: string;
  reason?: string;
};

export type EmpiChallenge = {
  challengeId: string;
  kupid: string;
  orgRef: string;
  purpose: string;
  audience: string;
  expiresAt: string;
  /** Hash of the one-time secret. The raw secret is never stored. */
  tokenHash?: string;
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
  getMapping(mappingId: string): Promise<EmpiProviderLocalMapping | null>;
  /** Mapping for the local record that is ACTIVE or SUSPENDED (used to refuse silent relink of a suspended record). */
  findOpenMapping(orgRef: string, localPatientRef: string): Promise<EmpiProviderLocalMapping | null>;
  /** Conditional ACTIVE|SUSPENDED → REVOKED. Returns false when it was not revocable. */
  revokeMapping(mappingId: string, at: string, reason: string, operatorRef: string): Promise<boolean>;
  /** Conditional revoke of a document binding; frees the namespace+value for another master. */
  revokeDocument(documentId: string, at: string): Promise<boolean>;
  getDocumentById(documentId: string): Promise<EmpiDocumentBinding | null>;
  /**
   * Atomic merge: both masters must be ACTIVE at commit time (conditional update / row locks), source becomes
   * MERGED, lineage row written. Throws EmpiInvariantError MERGE_*_INACTIVE when not satisfied.
   */
  merge(lineage: EmpiMergeLineage): Promise<void>;
  /** Atomic compensation: lineage not yet undone and source still MERGED into that survivor. False otherwise. */
  unmerge(mergeId: string, at: string, operatorRef: string, reason: string): Promise<boolean>;
  getLineage(mergeId: string): Promise<EmpiMergeLineage | null>;
  appendAudit(entry: EmpiAuditEntry): Promise<void>;
}

export class EmpiInvariantError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EmpiInvariantError";
    this.code = code;
  }
}

const nonBlank = (v?: string) => typeof v === "string" && v.trim().length > 0;

/** In-memory store for fixture tests, not for production. Mirrors the DB constraints of a durable store. */
export class InMemoryEmpiPersistence implements EmpiPersistence {
  masters = new Map<string, EmpiMasterRecord>();
  mappings = new Map<string, EmpiProviderLocalMapping>();
  documents = new Map<string, EmpiDocumentBinding>();
  challenges = new Map<string, EmpiChallenge>();
  lineage = new Map<string, EmpiMergeLineage>();
  audit: EmpiAuditEntry[] = [];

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
  async findOpenMapping(orgRef: string, localPatientRef: string) {
    for (const m of this.mappings.values()) {
      if (m.orgRef === orgRef && m.localPatientRef === localPatientRef && (m.status === "ACTIVE" || m.status === "SUSPENDED")) return m;
    }
    return null;
  }
  async getMapping(mappingId: string) {
    return this.mappings.get(mappingId) ?? null;
  }
  async insertMapping(row: EmpiProviderLocalMapping) {
    if (this.mappings.has(row.mappingId)) throw new EmpiInvariantError("MAPPING_EXISTS", "duplicate mapping id");
    if (row.status !== "REVOKED" && (await this.findOpenMapping(row.orgRef, row.localPatientRef))) {
      throw new EmpiInvariantError("LOCAL_ALREADY_MAPPED", "active or suspended mapping exists");
    }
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
  async revokeMapping(mappingId: string, at: string, reason: string, operatorRef: string) {
    const m = this.mappings.get(mappingId);
    if (!m || m.status === "REVOKED") return false;
    this.mappings.set(mappingId, { ...m, status: "REVOKED", revokedAt: at, revokeReason: reason, revokedBy: operatorRef });
    return true;
  }
  async getDocument(namespace: string, valueBlindIndex: string) {
    for (const d of this.documents.values()) {
      if (d.namespace === namespace && d.valueBlindIndex === valueBlindIndex && !d.revokedAt) return d;
    }
    return null;
  }
  async getDocumentById(documentId: string) {
    return this.documents.get(documentId) ?? null;
  }
  async insertDocument(row: EmpiDocumentBinding) {
    if (this.documents.has(row.documentId)) throw new EmpiInvariantError("DOCUMENT_EXISTS", "duplicate document id");
    const active = await this.getDocument(row.namespace, row.valueBlindIndex);
    if (active && !row.revokedAt) throw new EmpiInvariantError("DOCUMENT_CONFLICT", "active binding exists for this document");
    this.documents.set(row.documentId, row);
  }
  async revokeDocument(documentId: string, at: string) {
    const d = this.documents.get(documentId);
    if (!d || d.revokedAt) return false;
    this.documents.set(documentId, { ...d, revokedAt: at });
    return true;
  }
  async getChallenge(challengeId: string) {
    return this.challenges.get(challengeId) ?? null;
  }
  async insertChallenge(row: EmpiChallenge) {
    this.challenges.set(row.challengeId, row);
  }
  async consumeChallenge(challengeId: string, at: string) {
    // Synchronous check-and-set: atomic within one event-loop turn (a DB store uses a conditional UPDATE).
    const ch = this.challenges.get(challengeId);
    if (!ch || ch.consumedAt || ch.revokedAt || ch.expiresAt <= at) return false;
    this.challenges.set(challengeId, { ...ch, consumedAt: at });
    return true;
  }
  async merge(l: EmpiMergeLineage) {
    const src = this.masters.get(l.sourceKupid);
    const dst = this.masters.get(l.survivorKupid);
    if (!src || src.status !== "ACTIVE") throw new EmpiInvariantError("MERGE_SOURCE_INACTIVE", "source not active");
    if (!dst || dst.status !== "ACTIVE") throw new EmpiInvariantError("MERGE_SURVIVOR_INACTIVE", "survivor not active");
    this.masters.set(l.sourceKupid, { ...src, status: "MERGED", mergedIntoKupid: l.survivorKupid });
    this.lineage.set(l.mergeId, l);
  }
  async unmerge(mergeId: string, at: string, operatorRef: string, reason: string) {
    const l = this.lineage.get(mergeId);
    if (!l || l.undoneAt) return false;
    const src = this.masters.get(l.sourceKupid);
    if (!src || src.status !== "MERGED" || src.mergedIntoKupid !== l.survivorKupid) return false;
    this.masters.set(l.sourceKupid, { kupid: src.kupid, createdAt: src.createdAt, status: "ACTIVE" });
    this.lineage.set(mergeId, { ...l, undoneAt: at, undoneBy: operatorRef, undoReason: reason });
    return true;
  }
  async getLineage(mergeId: string) {
    return this.lineage.get(mergeId) ?? null;
  }
  async appendAudit(entry: EmpiAuditEntry) {
    this.audit.push(entry);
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
    const open = await this.store.findOpenMapping(input.orgRef, input.localPatientRef);
    if (open && open.status === "SUSPENDED") {
      throw new EmpiInvariantError("LOCAL_MAPPING_SUSPENDED", "suspended mapping must be revoked by an operator before relinking");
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
    await this.store.appendAudit({ at: input.at, action: "MAPPING_LINKED", kupid: input.kupid, refId: row.mappingId });
    return row;
  }

  /** Operator unlink: revokes the mapping (history kept). Requires operator and reason. */
  async unlinkLocal(input: { mappingId: string; at: string; operatorRef: string; reason: string }): Promise<void> {
    if (!nonBlank(input.operatorRef) || !nonBlank(input.reason)) {
      throw new EmpiInvariantError("OPERATOR_AND_REASON_REQUIRED", "operator and reason are required");
    }
    const m = await this.store.getMapping(input.mappingId);
    if (!m) throw new EmpiInvariantError("MAPPING_NOT_FOUND", "mapping missing");
    if (!(await this.store.revokeMapping(input.mappingId, input.at, input.reason, input.operatorRef))) {
      throw new EmpiInvariantError("MAPPING_NOT_ACTIVE", "mapping is not revocable");
    }
    await this.store.appendAudit({ at: input.at, action: "MAPPING_UNLINKED", kupid: m.kupid, refId: input.mappingId, operatorRef: input.operatorRef, reason: input.reason });
  }

  /**
   * Bind an authoritative document to a master. `evidence` MUST be an assessment computed server-side from
   * trusted records (assessAssurance with a trusted clock); IA3 or higher is required.
   */
  async bindAuthoritativeDocument(row: EmpiDocumentBinding, evidence?: AssuranceAssessment, at = ""): Promise<EmpiDocumentBinding> {
    if (!isKupid(row.kupid)) throw new EmpiInvariantError("INVALID_KUPID", "kupid invalid");
    if (!evidence || assuranceRank(evidence.level) < assuranceRank("IA3")) {
      throw new EmpiInvariantError("DOCUMENT_ASSURANCE_TOO_LOW", "authoritative binding requires IA3 evidence");
    }
    if (!/^[A-Z]{2}:[A-Z0-9_]+$/.test(row.namespace) || !nonBlank(row.valueBlindIndex)) {
      throw new EmpiInvariantError("DOCUMENT_NAMESPACE_INVALID", "namespace must be COUNTRY:DOCUMENT_TYPE");
    }
    const master = await this.store.getMaster(row.kupid);
    if (!master || master.status !== "ACTIVE") throw new EmpiInvariantError("MASTER_NOT_ACTIVE", "master identity missing or not active");
    const prior = await this.store.getDocument(row.namespace, row.valueBlindIndex);
    if (prior && prior.kupid !== row.kupid && !prior.revokedAt) {
      throw new EmpiInvariantError("DOCUMENT_CONFLICT", "authoritative document already bound to another master");
    }
    if (prior && prior.kupid === row.kupid) return prior;
    await this.store.insertDocument(row);
    await this.store.appendAudit({ at, action: "DOCUMENT_BOUND", kupid: row.kupid, refId: row.documentId });
    return row;
  }

  async revokeDocumentBinding(documentId: string, at: string, by: { operatorRef: string; reason: string }): Promise<void> {
    if (!nonBlank(by.operatorRef) || !nonBlank(by.reason)) {
      throw new EmpiInvariantError("OPERATOR_AND_REASON_REQUIRED", "operator and reason are required");
    }
    const d = await this.store.getDocumentById(documentId);
    if (!d || !(await this.store.revokeDocument(documentId, at))) throw new EmpiInvariantError("DOCUMENT_NOT_ACTIVE", "document binding not revocable");
    await this.store.appendAudit({ at, action: "DOCUMENT_REVOKED", kupid: d.kupid, refId: documentId, operatorRef: by.operatorRef, reason: by.reason });
  }

  /** Legacy unbound consume (kept for compatibility). Prefer consumeBoundChallenge. */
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
   * Single-use consume bound to the intended person, org, purpose and audience. `at` MUST come from the
   * server clock. Every failure (missing, wrong secret, wrong binding, expired, replayed, inactive master)
   * throws the same CHALLENGE_INVALID so callers cannot enumerate; the atomic consume is the last step.
   */
  async consumeBoundChallenge(
    challengeId: string,
    tokenHash: string,
    expected: { kupid: string; orgRef: string; purpose: string; audience: string },
    at: string,
  ): Promise<EmpiChallenge> {
    const invalid = () => new EmpiInvariantError("CHALLENGE_INVALID", "challenge invalid");
    const ch = await this.store.getChallenge(challengeId);
    if (!ch || !ch.tokenHash || ch.tokenHash !== tokenHash) throw invalid();
    if (ch.kupid !== expected.kupid || ch.orgRef !== expected.orgRef || ch.purpose !== expected.purpose || ch.audience !== expected.audience) throw invalid();
    if (ch.revokedAt || ch.consumedAt || ch.expiresAt <= at) throw invalid();
    const master = await this.store.getMaster(ch.kupid);
    if (!master || master.status !== "ACTIVE") throw invalid();
    if (!(await this.store.consumeChallenge(challengeId, at))) throw invalid();
    return { ...ch, consumedAt: at };
  }

  /**
   * Maker-checker soft merge. Lineage is kept and reversible (unmergeMasters). Products reconcile clinical and
   * financial domains separately under their owners.
   */
  async mergeMasters(source: string, survivor: string, at: string, approval?: EmpiMergeApproval): Promise<string> {
    if (!approval || !nonBlank(approval.operatorRef) || !nonBlank(approval.approverRef) || !nonBlank(approval.reason) || approval.operatorRef === approval.approverRef) {
      throw new EmpiInvariantError("MAKER_CHECKER_REQUIRED", "merge needs two distinct people and a reason");
    }
    if (source === survivor) throw new EmpiInvariantError("MERGE_SAME", "cannot merge identity into itself");
    const mergeId = `mrg_${source.slice(-12)}_${survivor.slice(-12)}_${at}`;
    await this.store.merge({ mergeId, sourceKupid: source, survivorKupid: survivor, at, ...approval });
    await this.store.appendAudit({ at, action: "MASTER_MERGED", kupid: source, refId: mergeId, operatorRef: approval.operatorRef, approverRef: approval.approverRef, reason: approval.reason });
    return mergeId;
  }

  async unmergeMasters(mergeId: string, at: string, approval: EmpiMergeApproval): Promise<void> {
    if (!nonBlank(approval.operatorRef) || !nonBlank(approval.approverRef) || !nonBlank(approval.reason) || approval.operatorRef === approval.approverRef) {
      throw new EmpiInvariantError("MAKER_CHECKER_REQUIRED", "unmerge needs two distinct people and a reason");
    }
    const l = await this.store.getLineage(mergeId);
    if (!l) throw new EmpiInvariantError("MERGE_NOT_UNDOABLE", "merge lineage missing");
    if (!(await this.store.unmerge(mergeId, at, approval.operatorRef, approval.reason))) {
      throw new EmpiInvariantError("MERGE_NOT_UNDOABLE", "merge already undone or state changed");
    }
    await this.store.appendAudit({ at, action: "MASTER_UNMERGED", kupid: l.sourceKupid, refId: mergeId, ...approval });
  }

  /** Follow the merge chain to the surviving master (cycle and depth guarded). */
  async resolveSurvivor(kupid: string): Promise<string> {
    const seen = new Set<string>();
    let cur = kupid;
    for (let i = 0; i < 32; i++) {
      if (seen.has(cur)) throw new EmpiInvariantError("MERGE_CYCLE", "merge lineage contains a cycle");
      seen.add(cur);
      const m = await this.store.getMaster(cur);
      if (!m) throw new EmpiInvariantError("MASTER_NOT_FOUND", "master missing");
      if (m.status !== "MERGED" || !m.mergedIntoKupid) return cur;
      cur = m.mergedIntoKupid;
    }
    throw new EmpiInvariantError("MERGE_CHAIN_TOO_DEEP", "merge chain too deep");
  }
}
