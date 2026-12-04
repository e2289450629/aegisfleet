import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PendingApproval } from '../../shared/types.ts';

/**
 * Isolated HMAC secret for x402 payment envelopes and stateless serverless approval tokens.
 * NEVER reuses any blockchain wallet private key (Sepolia / Hedera / Tachi).
 */
let fallbackEphemeralKey: string | null = null;

export function getControlPlaneHmacKey(purpose: 'x402' | 'approval'): Buffer {
  const configured = process.env.X402_SIGNING_SECRET?.trim();
  const baseSeed = configured || (
    process.env.VERCEL_PROJECT_ID ||
    process.env.APP_BASE_URL ||
    (fallbackEphemeralKey ??= randomBytes(32).toString('hex'))
  );
  // Domain-separated key derivation via SHA-256
  return createHash('sha256')
    .update(`aegisfleet:v1:${purpose}:${baseSeed}`)
    .digest();
}

export function hmacHex(purpose: 'x402' | 'approval', canonicalMessage: string): string {
  return createHmac('sha256', getControlPlaneHmacKey(purpose))
    .update(canonicalMessage)
    .digest('hex');
}

export function safeCompareHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0) return false;
  try {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

// Replay-protection store for single-use x402 payment nonces (5-minute TTL, bounded size)
const NONCE_TTL_MS = 5 * 60 * 1000;
const MAX_TRACKED_NONCES = 4096;
const consumedNonces = new Map<string, number>();

export function checkAndConsumeNonce(nonce: string, issuedAtIso: string, consume = true): {
  ok: boolean;
  reason?: string;
} {
  if (!nonce || nonce.length < 8 || nonce.length > 128) {
    return { ok: false, reason: 'Invalid x402 nonce format' };
  }
  const issuedMs = Date.parse(issuedAtIso);
  const now = Date.now();
  if (!Number.isFinite(issuedMs)) {
    return { ok: false, reason: 'Invalid x402 issuedAt timestamp' };
  }
  if (now - issuedMs > NONCE_TTL_MS) {
    return { ok: false, reason: 'x402 payment envelope expired (TTL 5m exceeded)' };
  }
  if (issuedMs - now > 60_000) {
    return { ok: false, reason: 'x402 payment timestamp is too far in the future' };
  }

  // Prune expired entries occasionally
  if (consumedNonces.size > MAX_TRACKED_NONCES) {
    for (const [k, exp] of consumedNonces.entries()) {
      if (exp <= now) consumedNonces.delete(k);
    }
  }

  const existingExp = consumedNonces.get(nonce);
  if (existingExp && existingExp > now) {
    return { ok: false, reason: 'x402 payment nonce already redeemed (replay rejected)' };
  }
  if (consume) {
    consumedNonces.set(nonce, now + NONCE_TTL_MS);
  }
  return { ok: true };
}

export function resetNonceStoreForTests(): void {
  consumedNonces.clear();
}

// Stateless HMAC token for Vercel Serverless Human-in-the-Loop approvals
function canonicalApprovalString(a: Pick<
  PendingApproval,
  'id' | 'actionHash' | 'createdAt' | 'agentEns' | 'targetAddress' | 'amountSats' | 'amountHbar' | 'x402ReceiptHash'
>): string {
  return [
    a.id,
    a.actionHash.toLowerCase(),
    a.createdAt,
    a.agentEns,
    a.targetAddress.toLowerCase(),
    String(a.amountSats),
    String(a.amountHbar),
    a.x402ReceiptHash.toLowerCase(),
  ].join('|');
}

export function signApprovalToken(
  approval: Pick<
    PendingApproval,
    'id' | 'actionHash' | 'createdAt' | 'agentEns' | 'targetAddress' | 'amountSats' | 'amountHbar' | 'x402ReceiptHash'
  >
): string {
  return hmacHex('approval', canonicalApprovalString(approval));
}

export function verifyApprovalToken(approval: PendingApproval): boolean {
  if (!approval.approvalToken) return false;
  const createdMs = Date.parse(approval.createdAt);
  if (!Number.isFinite(createdMs)) return false;
  // Valid for up to 24 hours across Vercel serverless cold starts
  if (Date.now() - createdMs > 24 * 60 * 60 * 1000) return false;
  const expected = signApprovalToken(approval);
  return safeCompareHex(approval.approvalToken, expected);
}

// Lightweight per-IP sliding window rate limiter
interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs = 60_000
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, b] of rateBuckets.entries()) {
      if (b.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const existing = rateBuckets.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: maxRequests - 1, retryAfterSeconds: 0 };
  }
  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - existing.count),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitsForTests(): void {
  rateBuckets.clear();
}

export function sanitizePublicError(err: unknown, fallback = 'Operation failed'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw) return fallback;
  // Strip URLs with credentials/keys, file paths, or long upstream traces
  const cleaned = raw
    .replace(/https?:\/\/[^\s)]+/gi, '[upstream-endpoint]')
    .replace(/[A-Za-z]:\\[^\s)]+/g, '[path]')
    .replace(/(0x)?[0-9a-f]{64}/gi, '[redacted-secret-or-hash]')
    .trim();
  if (!cleaned || cleaned.length > 180) {
    return fallback;
  }
  return cleaned;
}
