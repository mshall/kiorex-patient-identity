import { createHmac, createPublicKey, createPrivateKey, sign as nodeSign, verify as nodeVerify, timingSafeEqual, type KeyObject } from "node:crypto";
import { IdentityError, toDate, type NowInput } from "./util.js";

/*
 * Compact signed tokens: `<prefix>.<payload base64url JSON>.<signature base64url>`.
 *  - kxhp1: Digital Health Passport (short lived, single use, NO demographics: only an opaque subject reference).
 *  - kxrg1: registration link for QR self registration and WhatsApp links (branch permanent links are rotatable, session links single use).
 * HMAC-SHA256 (HS256) by default, ES256 through a signer interface like erx-core's. The verifier decides the algorithm from the
 * KEY it is given and rejects a token that claims another one (no algorithm confusion). Signature comparison is constant time.
 * Keys are supplied by the caller; this module reads no environment and no clock.
 */

export const PASSPORT_PREFIX = "kxhp1";
export const REGISTRATION_PREFIX = "kxrg1";
export const DEFAULT_PASSPORT_TTL_SECONDS = 120;
export const MAX_PASSPORT_TTL_SECONDS = 600;
export const DEFAULT_SESSION_LINK_TTL_SECONDS = 900;
export const MAX_SESSION_LINK_TTL_SECONDS = 3600;
const CLOCK_SKEW_SECONDS = 5;

export type TokenAlg = "HS256" | "ES256";

/** An HMAC key with an id, so keys can be rotated (the id travels inside the token). Secret must be at least 16 bytes. */
export interface HmacKey { kid: string; secret: string | Buffer }

/** ES256 signing interface (same shape as erx-core's signer: raw 64 byte r||s signature). */
export interface Es256Signer { readonly kid: string; sign(data: Buffer): Promise<Buffer> | Buffer }
/** ES256 verifying key: a Node KeyObject or a PEM string. */
export interface Es256VerifyKey { kid: string; publicKey: KeyObject | string }

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function secretOf(k: HmacKey): Buffer {
  const buf = typeof k.secret === "string" ? Buffer.from(k.secret, "utf8") : k.secret;
  if (buf.length < 16) throw new IdentityError("KEY_TOO_SHORT");
  if (!k.kid) throw new IdentityError("KEY_ID_REQUIRED");
  return buf;
}

const hmac = (k: HmacKey, data: string) => createHmac("sha256", secretOf(k)).update(data).digest();

function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function encode(prefix: string, payload: Record<string, unknown>, sign: (input: string) => Buffer): string {
  const body = b64u(JSON.stringify(payload));
  const input = `${prefix}.${body}`;
  return `${input}.${b64u(sign(input))}`;
}

interface Parsed { input: string; payload: Record<string, unknown>; sig: Buffer }

function parse(token: string, prefix: string): Parsed | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== prefix) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(parts[1]!) || !/^[A-Za-z0-9_-]+$/.test(parts[2]!)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as unknown;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    return { input: `${parts[0]}.${parts[1]}`, payload: payload as Record<string, unknown>, sig: Buffer.from(parts[2]!, "base64url") };
  } catch { return null; }
}

function es256Verify(input: string, sig: Buffer, key: Es256VerifyKey): boolean {
  if (sig.length !== 64) return false;
  try {
    const pub = typeof key.publicKey === "string" ? createPublicKey(key.publicKey) : key.publicKey;
    return nodeVerify("sha256", Buffer.from(input), { key: pub, dsaEncoding: "ieee-p1363" }, sig);
  } catch { return false; }
}

/** ES256 signer from a PEM private key, for tests and simple deployments. Production should wrap a KMS client behind `Es256Signer`. */
export function createEs256Signer(privateKeyPem: string, kid: string): Es256Signer {
  const key = createPrivateKey(privateKeyPem);
  return { kid, sign: (data) => nodeSign("sha256", data, { key, dsaEncoding: "ieee-p1363" }) };
}

const epoch = (now: NowInput) => Math.floor(toDate(now).getTime() / 1000);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

// ---------------------------------------------------------------------------------------------------------------------------
// Digital Health Passport
// ---------------------------------------------------------------------------------------------------------------------------

export type PassportPurpose = "IDENTITY_SHARE" | "CHECK_IN";
export const ANY_ON_SCAN = "ANY_ON_SCAN";

export interface PassportIssueInput {
  /** Opaque reference to the patient. Never a name, phone or national id. */
  subjectRef: string;
  /** A tenant id, or "ANY_ON_SCAN" to let whichever provider scans it redeem it. */
  providerScope: string;
  purpose: PassportPurpose;
  ttlSeconds?: number;
  /** Unique token id (caller generates it, e.g. a UUID); used for single use enforcement. */
  jti: string;
  now: NowInput;
}

export interface PassportPayload { v: 1; alg: TokenAlg; kid: string; sub: string; jti: string; scope: string; purpose: PassportPurpose; iat: number; exp: number }

function passportPayload(input: PassportIssueInput, alg: TokenAlg, kid: string): PassportPayload {
  const ttl = input.ttlSeconds ?? DEFAULT_PASSPORT_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0) throw new IdentityError("TTL_INVALID");
  if (ttl > MAX_PASSPORT_TTL_SECONDS) throw new IdentityError("TTL_TOO_LONG");
  if (!isStr(input.subjectRef) || !isStr(input.jti) || !isStr(input.providerScope)) throw new IdentityError("TOKEN_INPUT_INVALID");
  if (input.purpose !== "IDENTITY_SHARE" && input.purpose !== "CHECK_IN") throw new IdentityError("PURPOSE_INVALID");
  const iat = epoch(input.now);
  return { v: 1, alg, kid, sub: input.subjectRef, jti: input.jti, scope: input.providerScope, purpose: input.purpose, iat, exp: iat + ttl };
}

/** Issues a `kxhp1` token signed with HMAC-SHA256. The payload holds NO demographics. */
export function issuePassportToken(input: PassportIssueInput, key: HmacKey): string {
  const p = passportPayload(input, "HS256", key.kid);
  return encode(PASSPORT_PREFIX, p as unknown as Record<string, unknown>, (i) => hmac(key, i));
}

/** Same token signed with an ES256 signer. */
export async function issuePassportTokenEs256(input: PassportIssueInput, signer: Es256Signer): Promise<string> {
  const p = passportPayload(input, "ES256", signer.kid);
  const body = b64u(JSON.stringify(p));
  const inputStr = `${PASSPORT_PREFIX}.${body}`;
  const sig = await signer.sign(Buffer.from(inputStr));
  return `${inputStr}.${b64u(sig)}`;
}

export type PassportCode = "EXPIRED" | "BAD_SIGNATURE" | "REPLAYED" | "WRONG_SCOPE" | "WRONG_PURPOSE" | "MALFORMED" | "UNKNOWN_KEY" | "NOT_YET_VALID";
export type PassportVerification = { ok: true; payload: PassportPayload } | { ok: false; code: PassportCode };

export interface PassportVerifyOptions {
  now: NowInput;
  expectedPurpose?: PassportPurpose;
  /** The provider (tenant) redeeming the token. A token scoped to another tenant is WRONG_SCOPE; ANY_ON_SCAN tokens accept any provider. */
  providerTenantId?: string;
  /** Single use: return true when this jti was already redeemed. The caller must record the jti after an ok result. */
  isJtiUsed?: (jti: string) => boolean;
}

function checkPassportClaims(p: Record<string, unknown>, opts: PassportVerifyOptions): PassportVerification {
  if (p.v !== 1 || !isStr(p.sub) || !isStr(p.jti) || !isStr(p.scope) || !isStr(p.kid) || !isInt(p.iat) || !isInt(p.exp) || (p.purpose !== "IDENTITY_SHARE" && p.purpose !== "CHECK_IN")) return { ok: false, code: "MALFORMED" };
  const now = epoch(opts.now);
  if (p.iat > now + CLOCK_SKEW_SECONDS) return { ok: false, code: "NOT_YET_VALID" };
  if (now >= p.exp) return { ok: false, code: "EXPIRED" };
  if (opts.expectedPurpose && p.purpose !== opts.expectedPurpose) return { ok: false, code: "WRONG_PURPOSE" };
  if (p.scope !== ANY_ON_SCAN && p.scope !== opts.providerTenantId) return { ok: false, code: "WRONG_SCOPE" };
  if (opts.isJtiUsed?.(p.jti)) return { ok: false, code: "REPLAYED" };
  return { ok: true, payload: p as unknown as PassportPayload };
}

function pickHmac(keys: HmacKey | HmacKey[], kid: unknown): HmacKey | null {
  const list = Array.isArray(keys) ? keys : [keys];
  return list.find((k) => k.kid === kid) ?? null;
}

/** Verifies a `kxhp1` HMAC token. `keys` may be a keyring: the key is chosen by the token's `kid` (rotation: keep old keys until their tokens expire). */
export function verifyPassportToken(token: string, keys: HmacKey | HmacKey[], opts: PassportVerifyOptions): PassportVerification {
  const parsed = parse(token, PASSPORT_PREFIX);
  if (!parsed) return { ok: false, code: "MALFORMED" };
  if (parsed.payload.alg !== "HS256" || !isStr(parsed.payload.kid)) return { ok: false, code: "MALFORMED" };
  const key = pickHmac(keys, parsed.payload.kid);
  if (!key) return { ok: false, code: "UNKNOWN_KEY" };
  if (!constantTimeEqual(hmac(key, parsed.input), parsed.sig)) return { ok: false, code: "BAD_SIGNATURE" };
  return checkPassportClaims(parsed.payload, opts);
}

/** Verifies a `kxhp1` ES256 token. */
export function verifyPassportTokenEs256(token: string, keys: Es256VerifyKey | Es256VerifyKey[], opts: PassportVerifyOptions): PassportVerification {
  const parsed = parse(token, PASSPORT_PREFIX);
  if (!parsed) return { ok: false, code: "MALFORMED" };
  if (parsed.payload.alg !== "ES256" || !isStr(parsed.payload.kid)) return { ok: false, code: "MALFORMED" };
  const list = Array.isArray(keys) ? keys : [keys];
  const key = list.find((k) => k.kid === parsed.payload.kid);
  if (!key) return { ok: false, code: "UNKNOWN_KEY" };
  if (!es256Verify(parsed.input, parsed.sig, key)) return { ok: false, code: "BAD_SIGNATURE" };
  return checkPassportClaims(parsed.payload, opts);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Registration links
// ---------------------------------------------------------------------------------------------------------------------------

export type RegistrationLinkKind = "BRANCH_PERMANENT" | "SESSION";

export interface RegistrationLinkInput {
  tenantId: string;
  branchId: string;
  kind: RegistrationLinkKind;
  /** SESSION only. Default 900 s, max 3600 s. */
  ttlSeconds?: number;
  /** Unique id. For SESSION links it is the single use handle. */
  nonce: string;
  now: NowInput;
}

export interface RegistrationLinkPayload { v: 1; alg: "HS256"; kid: string; tid: string; bid: string; kind: RegistrationLinkKind; nonce: string; iat: number; exp?: number }

/**
 * Issues a `kxrg1` registration link token. BRANCH_PERMANENT links carry no `exp` but carry the signing key id `kid`: removing
 * that key from the verifier keyring (or listing it as revoked) kills every link signed with it, so they can be rotated.
 * SESSION links are short lived and single use (the nonce is checked with `isNonceUsed`).
 */
export function issueRegistrationLink(input: RegistrationLinkInput, key: HmacKey): string {
  if (!isStr(input.tenantId) || !isStr(input.branchId) || !isStr(input.nonce)) throw new IdentityError("TOKEN_INPUT_INVALID");
  if (input.kind !== "BRANCH_PERMANENT" && input.kind !== "SESSION") throw new IdentityError("KIND_INVALID");
  const iat = epoch(input.now);
  const payload: RegistrationLinkPayload = { v: 1, alg: "HS256", kid: key.kid, tid: input.tenantId, bid: input.branchId, kind: input.kind, nonce: input.nonce, iat };
  if (input.kind === "SESSION") {
    const ttl = input.ttlSeconds ?? DEFAULT_SESSION_LINK_TTL_SECONDS;
    if (!Number.isInteger(ttl) || ttl <= 0) throw new IdentityError("TTL_INVALID");
    if (ttl > MAX_SESSION_LINK_TTL_SECONDS) throw new IdentityError("TTL_TOO_LONG");
    payload.exp = iat + ttl;
  } else if (input.ttlSeconds !== undefined) throw new IdentityError("TTL_NOT_ALLOWED");
  return encode(REGISTRATION_PREFIX, payload as unknown as Record<string, unknown>, (i) => hmac(key, i));
}

export type RegistrationLinkCode = "EXPIRED" | "BAD_SIGNATURE" | "REPLAYED" | "WRONG_TENANT" | "MALFORMED" | "UNKNOWN_KEY" | "REVOKED" | "NOT_YET_VALID";
export type RegistrationLinkVerification = { ok: true; payload: RegistrationLinkPayload } | { ok: false; code: RegistrationLinkCode };

export interface RegistrationLinkVerifyOptions {
  now: NowInput;
  /** The tenant the link must belong to. */
  tenantId: string;
  branchId?: string;
  /** SESSION links: true when the nonce was already used. */
  isNonceUsed?: (nonce: string) => boolean;
  /** Key ids revoked without removing them from the keyring. */
  revokedKids?: string[];
}

export function verifyRegistrationLink(token: string, keys: HmacKey | HmacKey[], opts: RegistrationLinkVerifyOptions): RegistrationLinkVerification {
  const parsed = parse(token, REGISTRATION_PREFIX);
  if (!parsed) return { ok: false, code: "MALFORMED" };
  const p = parsed.payload;
  if (p.v !== 1 || p.alg !== "HS256" || !isStr(p.kid) || !isStr(p.tid) || !isStr(p.bid) || !isStr(p.nonce) || !isInt(p.iat) || (p.kind !== "BRANCH_PERMANENT" && p.kind !== "SESSION")) return { ok: false, code: "MALFORMED" };
  if (p.kind === "SESSION" && !isInt(p.exp)) return { ok: false, code: "MALFORMED" };
  if (p.kind === "BRANCH_PERMANENT" && p.exp !== undefined) return { ok: false, code: "MALFORMED" };
  const key = pickHmac(keys, p.kid);
  if (!key) return { ok: false, code: "UNKNOWN_KEY" };
  if (!constantTimeEqual(hmac(key, parsed.input), parsed.sig)) return { ok: false, code: "BAD_SIGNATURE" };
  if (opts.revokedKids?.includes(p.kid)) return { ok: false, code: "REVOKED" };
  if (p.tid !== opts.tenantId || (opts.branchId !== undefined && p.bid !== opts.branchId)) return { ok: false, code: "WRONG_TENANT" };
  const now = epoch(opts.now);
  if (p.iat > now + CLOCK_SKEW_SECONDS) return { ok: false, code: "NOT_YET_VALID" };
  if (p.kind === "SESSION") {
    if (now >= (p.exp as number)) return { ok: false, code: "EXPIRED" };
    if (opts.isNonceUsed?.(p.nonce as string)) return { ok: false, code: "REPLAYED" };
  }
  return { ok: true, payload: p as unknown as RegistrationLinkPayload };
}
