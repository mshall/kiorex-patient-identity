import { describe, expect, it } from "vitest";
import { EmpiRegistry, InMemoryEmpiPersistence } from "../src/empi-registry.js";

const AT = "2026-12-09T10:00:00Z";
const auth = { matchOutcome: "VERIFIED_EXISTING" as const, assurance: "IA3" as const, linkingAuthorized: true, centralMatchingPermitted: true };
const setup = async () => {
  const store = new InMemoryEmpiPersistence();
  const reg = new EmpiRegistry(store);
  return { store, reg, a: await reg.createMaster(AT), b: await reg.createMaster(AT) };
};
const ia3 = { level: "IA3" as const, reasons: [], legalIdentityNotEstablished: false };

describe("B1 lifecycle: unlink / relink", () => {
  it("revokes a mapping with reason + operator, then allows a clean re-link; audit recorded", async () => {
    const { store, reg, a, b } = await setup();
    await reg.linkLocal({ kupid: a.kupid, orgRef: "o1", localPatientRef: "p1", mappingId: "m1", at: AT, auth });
    await reg.unlinkLocal({ mappingId: "m1", at: AT, operatorRef: "op1", reason: "wrong person" });
    expect((await store.getMapping("m1"))?.status).toBe("REVOKED");
    const again = await reg.linkLocal({ kupid: b.kupid, orgRef: "o1", localPatientRef: "p1", mappingId: "m2", at: AT, auth });
    expect(again.kupid).toBe(b.kupid);
    expect(store.audit.map((x) => x.action)).toEqual(expect.arrayContaining(["MAPPING_UNLINKED"]));
  });
  it("unlink requires operator and reason; second unlink is rejected", async () => {
    const { reg, a } = await setup();
    await reg.linkLocal({ kupid: a.kupid, orgRef: "o1", localPatientRef: "p1", mappingId: "m1", at: AT, auth });
    await expect(reg.unlinkLocal({ mappingId: "m1", at: AT, operatorRef: "", reason: "x" })).rejects.toMatchObject({ code: "OPERATOR_AND_REASON_REQUIRED" });
    await expect(reg.unlinkLocal({ mappingId: "m1", at: AT, operatorRef: "op", reason: " " })).rejects.toMatchObject({ code: "OPERATOR_AND_REASON_REQUIRED" });
    await reg.unlinkLocal({ mappingId: "m1", at: AT, operatorRef: "op", reason: "r" });
    await expect(reg.unlinkLocal({ mappingId: "m1", at: AT, operatorRef: "op", reason: "r" })).rejects.toMatchObject({ code: "MAPPING_NOT_ACTIVE" });
  });
  it("suspended mapping blocks a second active mapping for the same local record (no silent relink elsewhere)", async () => {
    const { store, reg, a, b } = await setup();
    await reg.linkLocal({ kupid: a.kupid, orgRef: "o1", localPatientRef: "p1", mappingId: "m1", at: AT, auth });
    await store.suspendMapping("m1", AT);
    // a suspended mapping is not ACTIVE, so relink is allowed only after explicit revoke? it must NOT be silent:
    await expect(reg.linkLocal({ kupid: b.kupid, orgRef: "o1", localPatientRef: "p1", mappingId: "m2", at: AT, auth })).rejects.toMatchObject({ code: "LOCAL_MAPPING_SUSPENDED" });
  });
});

describe("B1 merge / unmerge", () => {
  it("merge requires maker-checker with distinct people and a reason", async () => {
    const { reg, a, b } = await setup();
    await expect(reg.mergeMasters(a.kupid, b.kupid, AT, { operatorRef: "u1", approverRef: "u1", reason: "dup" })).rejects.toMatchObject({ code: "MAKER_CHECKER_REQUIRED" });
    await expect(reg.mergeMasters(a.kupid, b.kupid, AT, { operatorRef: "u1", approverRef: "u2", reason: "" })).rejects.toMatchObject({ code: "MAKER_CHECKER_REQUIRED" });
    await expect((reg as never as { mergeMasters(...a: unknown[]): Promise<void> }).mergeMasters(a.kupid, b.kupid, AT)).rejects.toMatchObject({ code: "MAKER_CHECKER_REQUIRED" });
  });
  it("merge keeps lineage, resolves alias, blocks cycles and re-merge; unmerge compensates", async () => {
    const { store, reg, a, b } = await setup();
    const mid = await reg.mergeMasters(a.kupid, b.kupid, AT, { operatorRef: "u1", approverRef: "u2", reason: "dup confirmed" });
    expect((await store.getMaster(a.kupid))?.status).toBe("MERGED");
    expect(await reg.resolveSurvivor(a.kupid)).toBe(b.kupid);
    await expect(reg.mergeMasters(b.kupid, a.kupid, AT, { operatorRef: "u1", approverRef: "u2", reason: "cycle" })).rejects.toMatchObject({ code: "MERGE_SURVIVOR_INACTIVE" });
    await reg.unmergeMasters(mid, AT, { operatorRef: "u3", approverRef: "u4", reason: "was twins" });
    expect((await store.getMaster(a.kupid))?.status).toBe("ACTIVE");
    expect(await reg.resolveSurvivor(a.kupid)).toBe(a.kupid);
    await expect(reg.unmergeMasters(mid, AT, { operatorRef: "u3", approverRef: "u4", reason: "again" })).rejects.toMatchObject({ code: "MERGE_NOT_UNDOABLE" });
  });
  it("link to a merged master is refused (must link to survivor)", async () => {
    const { reg, a, b } = await setup();
    await reg.mergeMasters(a.kupid, b.kupid, AT, { operatorRef: "u1", approverRef: "u2", reason: "dup" });
    await expect(reg.linkLocal({ kupid: a.kupid, orgRef: "o", localPatientRef: "p", mappingId: "m", at: AT, auth })).rejects.toMatchObject({ code: "MASTER_NOT_ACTIVE" });
  });
});

describe("B1 documents", () => {
  const row = (kupid: string, id = "d1") => ({ documentId: id, kupid, namespace: "EG:NATIONAL_ID", documentType: "NATIONAL_ID", valueBlindIndex: "h1" });
  it("requires IA3 trusted evidence and a country:type namespace", async () => {
    const { reg, a } = await setup();
    await expect(reg.bindAuthoritativeDocument(row(a.kupid), { level: "IA2", reasons: [], legalIdentityNotEstablished: true })).rejects.toMatchObject({ code: "DOCUMENT_ASSURANCE_TOO_LOW" });
    await expect(reg.bindAuthoritativeDocument({ ...row(a.kupid), namespace: "anything" }, ia3)).rejects.toMatchObject({ code: "DOCUMENT_NAMESPACE_INVALID" });
    await reg.bindAuthoritativeDocument(row(a.kupid), ia3, AT);
  });
  it("only one active binding per namespace+value; revocation frees it", async () => {
    const { store, reg, a, b } = await setup();
    await reg.bindAuthoritativeDocument(row(a.kupid), ia3, AT);
    await expect(reg.bindAuthoritativeDocument(row(b.kupid, "d2"), ia3)).rejects.toMatchObject({ code: "DOCUMENT_CONFLICT" });
    await reg.revokeDocumentBinding("d1", AT, { operatorRef: "u1", reason: "forged" });
    await reg.bindAuthoritativeDocument(row(b.kupid, "d2"), ia3);
    expect((await store.getDocument("EG:NATIONAL_ID", "h1"))?.kupid).toBe(b.kupid);
  });
  it("store-level uniqueness holds even if the registry pre-check is bypassed", async () => {
    const { store, a, b } = await setup();
    await store.insertDocument(row(a.kupid));
    await expect(store.insertDocument(row(b.kupid, "d2"))).rejects.toMatchObject({ code: "DOCUMENT_CONFLICT" });
  });
});

describe("B1 challenges", () => {
  const mk = (kupid: string, over = {}) => ({ challengeId: "c1", kupid, orgRef: "o1", purpose: "LINK", audience: "o1", expiresAt: "2026-12-09T11:00:00Z", tokenHash: "H", ...over });
  const exp = (kupid: string) => ({ kupid, orgRef: "o1", purpose: "LINK", audience: "o1" });
  it("consumes once when token hash and bindings match; replay, wrong token, wrong binding, expiry all fail uniformly", async () => {
    const { store, reg, a, b } = await setup();
    await store.insertChallenge(mk(a.kupid));
    for (const bad of [
      { tokenHash: "WRONG", expected: exp(a.kupid) },
      { tokenHash: "H", expected: exp(b.kupid) },
      { tokenHash: "H", expected: { ...exp(a.kupid), orgRef: "o2" } },
      { tokenHash: "H", expected: { ...exp(a.kupid), purpose: "CLAIM" } },
      { tokenHash: "H", expected: { ...exp(a.kupid), audience: "other" } },
    ]) {
      await expect(reg.consumeBoundChallenge("c1", bad.tokenHash, bad.expected, AT)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    }
    await reg.consumeBoundChallenge("c1", "H", exp(a.kupid), AT);
    await expect(reg.consumeBoundChallenge("c1", "H", exp(a.kupid), AT)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    await store.insertChallenge(mk(a.kupid, { challengeId: "c2" }));
    await expect(reg.consumeBoundChallenge("c2", "H", exp(a.kupid), "2026-12-09T11:00:00Z")).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    await expect(reg.consumeBoundChallenge("nope", "H", exp(a.kupid), AT)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
  });
  it("challenge for a merged / inactive master cannot be consumed", async () => {
    const { store, reg, a, b } = await setup();
    await store.insertChallenge(mk(a.kupid));
    await reg.mergeMasters(a.kupid, b.kupid, AT, { operatorRef: "u1", approverRef: "u2", reason: "dup" });
    await expect(reg.consumeBoundChallenge("c1", "H", exp(a.kupid), AT)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
  });
  it("parallel consumption: exactly one wins", async () => {
    const { store, reg, a } = await setup();
    await store.insertChallenge(mk(a.kupid));
    const res = await Promise.allSettled(Array.from({ length: 8 }, () => reg.consumeBoundChallenge("c1", "H", exp(a.kupid), AT)));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});
