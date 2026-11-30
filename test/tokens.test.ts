import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ANY_ON_SCAN, IdentityError, createEs256Signer, issuePassportToken, issuePassportTokenEs256, issueRegistrationLink, verifyPassportToken,
  verifyPassportTokenEs256, verifyRegistrationLink, type HmacKey,
} from "../src/index.js";

const K1: HmacKey = { kid: "k1", secret: "secret-one-secret-one-secret-one!" };
const K2: HmacKey = { kid: "k2", secret: "secret-two-secret-two-secret-two!" };
const T0 = "2026-11-30T10:00:00Z";
const plus = (s: number) => new Date(Date.parse(T0) + s * 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const decode = (t: string) => JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;

const issue = (o: Partial<Parameters<typeof issuePassportToken>[0]> = {}, key = K1) =>
  issuePassportToken({ subjectRef: "subj-opaque-1", providerScope: "tenant-a", purpose: "IDENTITY_SHARE", jti: "jti-1", now: T0, ...o }, key);

describe("passport token", () => {
  it("has the kxhp1 compact shape and contains no demographics", () => {
    const t = issue();
    expect(t.startsWith("kxhp1.")).toBe(true);
    expect(t.split(".")).toHaveLength(3);
    const p = decode(t);
    expect(Object.keys(p).sort()).toEqual(["alg", "exp", "iat", "jti", "kid", "purpose", "scope", "sub", "v"]);
    expect(p).toMatchObject({ v: 1, sub: "subj-opaque-1", jti: "jti-1", scope: "tenant-a", purpose: "IDENTITY_SHARE", alg: "HS256", kid: "k1" });
    expect(p.exp).toBe((p.iat as number) + 120);
  });
  it("round trips", () => {
    const v = verifyPassportToken(issue(), K1, { now: plus(10), providerTenantId: "tenant-a", expectedPurpose: "IDENTITY_SHARE" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.payload.sub).toBe("subj-opaque-1");
  });
  it("ttl default 120, custom, max 600", () => {
    expect(decode(issue({ ttlSeconds: 600 })).exp).toBe((decode(issue({ ttlSeconds: 600 })).iat as number) + 600);
    expect(() => issue({ ttlSeconds: 601 })).toThrow(IdentityError);
    expect(() => issue({ ttlSeconds: 0 })).toThrow(IdentityError);
    expect(() => issue({ ttlSeconds: 1.5 })).toThrow(IdentityError);
    expect(() => issue({ jti: "" })).toThrow(IdentityError);
    expect(() => issue({ purpose: "X" as never })).toThrow(IdentityError);
  });
  it("expires", () => {
    const t = issue();
    expect(verifyPassportToken(t, K1, { now: plus(119), providerTenantId: "tenant-a" }).ok).toBe(true);
    expect(verifyPassportToken(t, K1, { now: plus(120), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "EXPIRED" });
    expect(verifyPassportToken(t, K1, { now: plus(5000), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "EXPIRED" });
  });
  it("rejects a token from the future", () => {
    expect(verifyPassportToken(issue(), K1, { now: plus(-60), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "NOT_YET_VALID" });
  });
  it("detects tampering with payload or signature", () => {
    const t = issue();
    const [pre, body, sig] = t.split(".") as [string, string, string];
    const forged = { ...decode(t), sub: "someone-else" };
    expect(verifyPassportToken(`${pre}.${b64(forged)}.${sig}`, K1, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
    const longer = { ...decode(t), exp: (decode(t).exp as number) + 100000 };
    expect(verifyPassportToken(`${pre}.${b64(longer)}.${sig}`, K1, { now: plus(1), providerTenantId: "tenant-a" }).ok).toBe(false);
    expect(verifyPassportToken(`${pre}.${body}.${sig.slice(0, -2)}AA`, K1, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
  });
  it("wrong key and unknown key", () => {
    const t = issue();
    expect(verifyPassportToken(t, { kid: "k1", secret: K2.secret }, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
    expect(verifyPassportToken(t, K2, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "UNKNOWN_KEY" });
  });
  it("key rotation: a keyring verifies old and new tokens, dropping the old key rejects its tokens", () => {
    const oldT = issue({}, K1), newT = issue({ jti: "j2" }, K2);
    const ring = [K2, K1];
    expect(verifyPassportToken(oldT, ring, { now: plus(1), providerTenantId: "tenant-a" }).ok).toBe(true);
    expect(verifyPassportToken(newT, ring, { now: plus(1), providerTenantId: "tenant-a" }).ok).toBe(true);
    expect(verifyPassportToken(oldT, [K2], { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "UNKNOWN_KEY" });
  });
  it("replay: a used jti is rejected", () => {
    const used = new Set<string>();
    const t = issue();
    const o = { now: plus(1), providerTenantId: "tenant-a", isJtiUsed: (j: string) => used.has(j) };
    const first = verifyPassportToken(t, K1, o);
    expect(first.ok).toBe(true);
    used.add("jti-1");
    expect(verifyPassportToken(t, K1, o)).toEqual({ ok: false, code: "REPLAYED" });
  });
  it("wrong tenant scope, ANY_ON_SCAN, wrong purpose", () => {
    const t = issue();
    expect(verifyPassportToken(t, K1, { now: plus(1), providerTenantId: "tenant-b" })).toEqual({ ok: false, code: "WRONG_SCOPE" });
    expect(verifyPassportToken(t, K1, { now: plus(1) })).toEqual({ ok: false, code: "WRONG_SCOPE" });
    const any = issue({ providerScope: ANY_ON_SCAN });
    expect(verifyPassportToken(any, K1, { now: plus(1), providerTenantId: "tenant-z" }).ok).toBe(true);
    expect(verifyPassportToken(t, K1, { now: plus(1), providerTenantId: "tenant-a", expectedPurpose: "CHECK_IN" })).toEqual({ ok: false, code: "WRONG_PURPOSE" });
    expect(verifyPassportToken(issue({ purpose: "CHECK_IN" }), K1, { now: plus(1), providerTenantId: "tenant-a", expectedPurpose: "CHECK_IN" }).ok).toBe(true);
  });
  it("malformed input", () => {
    for (const bad of ["", "abc", "kxhp1.a.b", "kxhp1..", "kxhp2.x.y.z", "kxhp1.%%%.###", `kxhp1.${b64([1])}.AAAA`, `kxhp1.${b64({ v: 1 })}.AAAA`, "x".repeat(5000)]) {
      expect(verifyPassportToken(bad, K1, { now: T0 })).toMatchObject({ ok: false, code: "MALFORMED" });
    }
    expect(verifyPassportToken(undefined as never, K1, { now: T0 })).toMatchObject({ ok: false });
  });
  it("claims with wrong types are MALFORMED even when correctly signed by an HMAC alg claim of ES256", () => {
    const es = issue();
    const p = { ...decode(es), alg: "ES256" };
    expect(verifyPassportToken(`kxhp1.${b64(p)}.${es.split(".")[2]}`, K1, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "MALFORMED" });
  });
  it("key length is enforced", () => {
    expect(() => issue({}, { kid: "x", secret: "short" })).toThrow(IdentityError);
    expect(() => issue({}, { kid: "", secret: K1.secret })).toThrow(IdentityError);
  });
  it("accepts Date, number and string clocks", () => {
    const t = issue({ now: new Date(T0) });
    expect(verifyPassportToken(t, K1, { now: Date.parse(T0) + 1000, providerTenantId: "tenant-a" }).ok).toBe(true);
    expect(() => issue({ now: "not a date" })).toThrow(IdentityError);
  });
});

describe("passport token ES256", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signer = createEs256Signer(privateKey.export({ type: "pkcs8", format: "pem" }) as string, "es-1");
  const vk = { kid: "es-1", publicKey };
  it("round trips and rejects tampering and algorithm confusion", async () => {
    const t = await issuePassportTokenEs256({ subjectRef: "s", providerScope: "t", purpose: "CHECK_IN", jti: "j", now: T0 }, signer);
    expect(decode(t).alg).toBe("ES256");
    expect(verifyPassportTokenEs256(t, vk, { now: plus(5), providerTenantId: "t" }).ok).toBe(true);
    expect(verifyPassportTokenEs256(t, { kid: "es-1", publicKey: publicKey.export({ type: "spki", format: "pem" }) as string }, { now: plus(5), providerTenantId: "t" }).ok).toBe(true);
    expect(verifyPassportTokenEs256(t, vk, { now: plus(500), providerTenantId: "t" })).toEqual({ ok: false, code: "EXPIRED" });
    const [pre, , sig] = t.split(".") as [string, string, string];
    expect(verifyPassportTokenEs256(`${pre}.${b64({ ...decode(t), sub: "x" })}.${sig}`, vk, { now: plus(5), providerTenantId: "t" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
    expect(verifyPassportTokenEs256(t, { kid: "other", publicKey }, { now: plus(5), providerTenantId: "t" })).toEqual({ ok: false, code: "UNKNOWN_KEY" });
    // an ES256 token is never accepted by the HMAC verifier and vice versa
    expect(verifyPassportToken(t, K1, { now: plus(5), providerTenantId: "t" })).toMatchObject({ ok: false });
    expect(verifyPassportTokenEs256(issue(), vk, { now: plus(5), providerTenantId: "tenant-a" })).toMatchObject({ ok: false, code: "MALFORMED" });
  });
  it("a signature from another key fails", async () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const t = await issuePassportTokenEs256({ subjectRef: "s", providerScope: "t", purpose: "CHECK_IN", jti: "j", now: T0 }, signer);
    expect(verifyPassportTokenEs256(t, { kid: "es-1", publicKey: other.publicKey }, { now: plus(5), providerTenantId: "t" })).toEqual({ ok: false, code: "BAD_SIGNATURE" });
  });
});

describe("registration links", () => {
  const issueLink = (o: Partial<Parameters<typeof issueRegistrationLink>[0]> = {}, key = K1) =>
    issueRegistrationLink({ tenantId: "tenant-a", branchId: "branch-1", kind: "SESSION", nonce: "n-1", now: T0, ...o }, key);
  it("has the kxrg1 shape", () => {
    expect(issueLink().startsWith("kxrg1.")).toBe(true);
  });
  it("BRANCH_PERMANENT has no exp but a kid, verifies any time", () => {
    const t = issueLink({ kind: "BRANCH_PERMANENT" });
    const p = decode(t);
    expect(p.exp).toBeUndefined();
    expect(p.kid).toBe("k1");
    expect(verifyRegistrationLink(t, K1, { now: plus(86400 * 400), tenantId: "tenant-a" }).ok).toBe(true);
    expect(verifyRegistrationLink(t, K1, { now: plus(86400 * 400), tenantId: "tenant-a", isNonceUsed: () => true }).ok).toBe(true);
  });
  it("permanent link rotation and revocation by key id", () => {
    const t = issueLink({ kind: "BRANCH_PERMANENT" });
    expect(verifyRegistrationLink(t, [K2], { now: plus(1), tenantId: "tenant-a" })).toEqual({ ok: false, code: "UNKNOWN_KEY" });
    expect(verifyRegistrationLink(t, [K1, K2], { now: plus(1), tenantId: "tenant-a", revokedKids: ["k1"] })).toEqual({ ok: false, code: "REVOKED" });
    expect(verifyRegistrationLink(t, [K2, K1], { now: plus(1), tenantId: "tenant-a" }).ok).toBe(true);
    const fresh = issueLink({ kind: "BRANCH_PERMANENT" }, K2);
    expect(verifyRegistrationLink(fresh, [K2], { now: plus(1), tenantId: "tenant-a" }).ok).toBe(true);
  });
  it("session links are short lived and single use", () => {
    const t = issueLink();
    expect(decode(t).exp).toBe((decode(t).iat as number) + 900);
    expect(verifyRegistrationLink(t, K1, { now: plus(899), tenantId: "tenant-a" }).ok).toBe(true);
    expect(verifyRegistrationLink(t, K1, { now: plus(900), tenantId: "tenant-a" })).toEqual({ ok: false, code: "EXPIRED" });
    const used = new Set(["n-1"]);
    expect(verifyRegistrationLink(t, K1, { now: plus(1), tenantId: "tenant-a", isNonceUsed: (n) => used.has(n) })).toEqual({ ok: false, code: "REPLAYED" });
    expect(() => issueLink({ ttlSeconds: 3601 })).toThrow(IdentityError);
    expect(() => issueLink({ ttlSeconds: 60 })).not.toThrow();
    expect(() => issueLink({ kind: "BRANCH_PERMANENT", ttlSeconds: 60 })).toThrow(IdentityError);
  });
  it("wrong tenant or branch", () => {
    const t = issueLink();
    expect(verifyRegistrationLink(t, K1, { now: plus(1), tenantId: "tenant-b" })).toEqual({ ok: false, code: "WRONG_TENANT" });
    expect(verifyRegistrationLink(t, K1, { now: plus(1), tenantId: "tenant-a", branchId: "branch-2" })).toEqual({ ok: false, code: "WRONG_TENANT" });
    expect(verifyRegistrationLink(t, K1, { now: plus(1), tenantId: "tenant-a", branchId: "branch-1" }).ok).toBe(true);
  });
  it("tampering: changing tenant, kind or removing exp fails", () => {
    const t = issueLink();
    const [pre, , sig] = t.split(".") as [string, string, string];
    for (const patch of [{ tid: "tenant-b" }, { kind: "BRANCH_PERMANENT" }, { exp: undefined }]) {
      const out = verifyRegistrationLink(`${pre}.${b64({ ...decode(t), ...patch })}.${sig}`, K1, { now: plus(1), tenantId: (patch as { tid?: string }).tid ?? "tenant-a" });
      expect(out.ok).toBe(false);
    }
  });
  it("passport and registration tokens are not interchangeable", () => {
    expect(verifyRegistrationLink(issue(), K1, { now: plus(1), tenantId: "tenant-a" })).toEqual({ ok: false, code: "MALFORMED" });
    expect(verifyPassportToken(issueLink(), K1, { now: plus(1), providerTenantId: "tenant-a" })).toEqual({ ok: false, code: "MALFORMED" });
  });
  it("malformed and invalid input", () => {
    expect(verifyRegistrationLink("kxrg1.a.b", K1, { now: T0, tenantId: "t" })).toEqual({ ok: false, code: "MALFORMED" });
    expect(() => issueLink({ kind: "OTHER" as never })).toThrow(IdentityError);
    expect(() => issueLink({ nonce: "" })).toThrow(IdentityError);
    expect(verifyRegistrationLink(issueLink(), K1, { now: plus(-100), tenantId: "tenant-a" })).toEqual({ ok: false, code: "NOT_YET_VALID" });
  });
});
