import { randomBytes } from 'node:crypto';
import { keccak256, toHex, verifyTypedData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { MarketTelemetry, MissionMode, X402RiskSignal } from '../../shared/types.js';
import { getDeploymentConfig } from '../../shared/deployments.js';
import { checkAndConsumeNonce, hmacHex, safeCompareHex } from './security.js';

export interface X402PaymentChallenge {
  x402Version: 2;
  error: string;
  accepts: Array<{
    scheme: 'exact';
    network: string;
    asset: string;
    maxAmountRequired: string;
    payTo: string;
    resource: string;
    description: string;
    mimeType: string;
    maxTimeoutSeconds: number;
    extra: {
      providerEns: string;
      unitDisplay: string;
    };
  }>;
}

export interface X402PaymentPayload {
  x402Version: 2;
  scheme: 'exact';
  network: string;
  payerEns: string;
  payerAddress?: `0x${string}`;
  amount: string;
  nonce: string;
  issuedAt: string;
  txHashOrVoucher: string;
  settlementMode?: 'hedera-live-hbar' | 'tachi-live-asig' | 'eip712-signed-voucher';
  settlementExplorerUrl?: string;
  signatureScheme?: 'eip712-secp256k1' | 'hmac-sha256';
  signature: string;
}

const X402_EIP712_DOMAIN = {
  name: 'AegisFleet x402 Risk Signal',
  version: '2',
  chainId: 296,
} as const;

const X402_EIP712_TYPES = {
  X402PaymentAuthorization: [
    { name: 'payerEns', type: 'string' },
    { name: 'network', type: 'string' },
    { name: 'amount', type: 'string' },
    { name: 'nonce', type: 'string' },
    { name: 'issuedAt', type: 'string' },
    { name: 'txHashOrVoucher', type: 'string' },
  ],
} as const;

function getAgentSignerAccount() {
  const rawKey = (process.env.SEPOLIA_PRIVATE_KEY || process.env.HEDERA_PRIVATE_KEY || '').trim();
  if (!rawKey) return null;
  const clean = rawKey.replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) return null;
  try {
    return privateKeyToAccount(`0x${clean}`);
  } catch {
    return null;
  }
}

export function buildX402Challenge(resourceUrl: string): X402PaymentChallenge {
  const cfg = getDeploymentConfig();
  const priceUsdc = process.env.X402_PRICE_USDC || '0.005';
  const priceSats = process.env.X402_PRICE_SATS || '100';
  const payTo =
    process.env.X402_PAY_TO_TESTNET ||
    cfg.tachi.vaultAddress ||
    '0x000000000000000000000000000000000000a402';

  return {
    x402Version: 2,
    error: 'Payment Required: settle x402 micro-toll to unlock signed BTC & DeFi risk signal.',
    accepts: [
      {
        scheme: 'exact',
        network: 'hedera-testnet:296',
        asset: 'HBAR (0.01 HBAR live micro-settlement)',
        maxAmountRequired: priceUsdc,
        payTo: cfg.hedera.accountId || payTo,
        resource: resourceUrl,
        description: 'Hedera live micro-settlement rail for oracle.aegisfleet.eth risk feed',
        mimeType: 'application/json',
        maxTimeoutSeconds: 60,
        extra: {
          providerEns: `oracle.${cfg.sepolia.parentDomain}`,
          unitDisplay: `0.01 HBAR ($${priceUsdc} USDC equiv.)`,
        },
      },
      {
        scheme: 'exact',
        network: 'tachi-signet-evm:0x54434849',
        asset: cfg.tachi.signalTokenAddress || 'aSIG (Tachi Signet ERC-20)',
        maxAmountRequired: priceSats,
        payTo,
        resource: resourceUrl,
        description:
          'Quantitative BTC volatility & liquidation-risk telemetry signal from oracle.aegisfleet.eth',
        mimeType: 'application/json',
        maxTimeoutSeconds: 60,
        extra: {
          providerEns: `oracle.${cfg.sepolia.parentDomain}`,
          unitDisplay: `${priceSats} sats / $${priceUsdc} USDC equiv.`,
        },
      },
    ],
  };
}

export function signAgentX402Payment(params: {
  payerEns: string;
  network: string;
  amount: string;
  txHashOrVoucher?: string;
  issuedAt?: string;
  nonce?: string;
  settlementMode?: X402PaymentPayload['settlementMode'];
  settlementExplorerUrl?: string;
}): string {
  const nonce = params.nonce || randomBytes(12).toString('hex');
  const issuedAt = params.issuedAt || new Date().toISOString();
  const txHashOrVoucher =
    params.txHashOrVoucher || `0x${randomBytes(32).toString('hex')}`;
  const canonical = `${params.payerEns}|${params.network}|${params.amount}|${nonce}|${issuedAt}|${txHashOrVoucher}`;
  const signature = hmacHex('x402', canonical);

  const payload: X402PaymentPayload = {
    x402Version: 2,
    scheme: 'exact',
    network: params.network,
    payerEns: params.payerEns,
    amount: params.amount,
    nonce,
    issuedAt,
    txHashOrVoucher,
    settlementMode: params.settlementMode || 'eip712-signed-voucher',
    settlementExplorerUrl: params.settlementExplorerUrl,
    signatureScheme: 'hmac-sha256',
    signature,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

/**
 * Cryptographic EIP-712 secp256k1 x402 payment authorization signed by sentinel.aegisfleet.eth's
 * testnet wallet key and optionally anchored to a real Hedera / Tachi micro-payment transaction ID.
 */
export async function signAgentX402PaymentEip712(params: {
  payerEns: string;
  network: string;
  amount: string;
  txHashOrVoucher?: string;
  issuedAt?: string;
  nonce?: string;
  settlementMode?: X402PaymentPayload['settlementMode'];
  settlementExplorerUrl?: string;
}): Promise<string> {
  const account = getAgentSignerAccount();
  if (!account) {
    return signAgentX402Payment(params);
  }
  const nonce = params.nonce || randomBytes(12).toString('hex');
  const issuedAt = params.issuedAt || new Date().toISOString();
  const txHashOrVoucher =
    params.txHashOrVoucher ||
    keccak256(toHex(`eip712-voucher:${params.payerEns}:${nonce}:${issuedAt}`));

  const signature = await account.signTypedData({
    domain: X402_EIP712_DOMAIN,
    types: X402_EIP712_TYPES,
    primaryType: 'X402PaymentAuthorization',
    message: {
      payerEns: params.payerEns,
      network: params.network,
      amount: params.amount,
      nonce,
      issuedAt,
      txHashOrVoucher,
    },
  });

  const payload: X402PaymentPayload = {
    x402Version: 2,
    scheme: 'exact',
    network: params.network,
    payerEns: params.payerEns,
    payerAddress: account.address,
    amount: params.amount,
    nonce,
    issuedAt,
    txHashOrVoucher,
    settlementMode: params.settlementMode || 'eip712-signed-voucher',
    settlementExplorerUrl: params.settlementExplorerUrl,
    signatureScheme: 'eip712-secp256k1',
    signature,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

export function verifyX402PaymentHeader(
  headerValue: string | undefined | null,
  options: { consumeNonce?: boolean } = { consumeNonce: true }
): { valid: boolean; payload?: X402PaymentPayload; reason?: string } {
  if (!headerValue || !headerValue.trim() || headerValue.length > 4096) {
    return { valid: false, reason: 'Missing or oversized X-PAYMENT header' };
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(headerValue.trim(), 'base64').toString('utf8')
    ) as X402PaymentPayload;
    if (
      decoded.x402Version !== 2 ||
      decoded.scheme !== 'exact' ||
      !decoded.payerEns ||
      !decoded.signature ||
      !decoded.nonce ||
      !decoded.issuedAt
    ) {
      return { valid: false, reason: 'Malformed x402 v2 payment envelope' };
    }
    const canonical = `${decoded.payerEns}|${decoded.network}|${decoded.amount}|${decoded.nonce}|${decoded.issuedAt}|${decoded.txHashOrVoucher}`;
    const expected = hmacHex('x402', canonical);
    if (!safeCompareHex(decoded.signature, expected)) {
      return { valid: false, reason: 'Invalid x402 payment signature digest' };
    }
    const replayCheck = checkAndConsumeNonce(
      decoded.nonce,
      decoded.issuedAt,
      options.consumeNonce !== false
    );
    if (!replayCheck.ok) {
      return { valid: false, reason: replayCheck.reason };
    }
    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, reason: 'Failed to decode base64 x402 payment header' };
  }
}

export async function verifyX402PaymentHeaderAsync(
  headerValue: string | undefined | null,
  options: { consumeNonce?: boolean } = { consumeNonce: true }
): Promise<{ valid: boolean; payload?: X402PaymentPayload; reason?: string }> {
  if (!headerValue || !headerValue.trim() || headerValue.length > 4096) {
    return { valid: false, reason: 'Missing or oversized X-PAYMENT header' };
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(headerValue.trim(), 'base64').toString('utf8')
    ) as X402PaymentPayload;
    if (
      decoded.x402Version !== 2 ||
      decoded.scheme !== 'exact' ||
      !decoded.payerEns ||
      !decoded.signature ||
      !decoded.nonce ||
      !decoded.issuedAt
    ) {
      return { valid: false, reason: 'Malformed x402 v2 payment envelope' };
    }

    if (decoded.signatureScheme === 'eip712-secp256k1' && decoded.payerAddress) {
      const okSig = await verifyTypedData({
        address: decoded.payerAddress,
        domain: X402_EIP712_DOMAIN,
        types: X402_EIP712_TYPES,
        primaryType: 'X402PaymentAuthorization',
        message: {
          payerEns: decoded.payerEns,
          network: decoded.network,
          amount: decoded.amount,
          nonce: decoded.nonce,
          issuedAt: decoded.issuedAt,
          txHashOrVoucher: decoded.txHashOrVoucher,
        },
        signature: decoded.signature as `0x${string}`,
      });
      if (!okSig) {
        return { valid: false, reason: 'Invalid EIP-712 secp256k1 x402 payment signature' };
      }
      const replayCheck = checkAndConsumeNonce(
        decoded.nonce,
        decoded.issuedAt,
        options.consumeNonce !== false
      );
      if (!replayCheck.ok) {
        return { valid: false, reason: replayCheck.reason };
      }
      return { valid: true, payload: decoded };
    }

    return verifyX402PaymentHeader(headerValue, options);
  } catch {
    return { valid: false, reason: 'Failed to verify x402 payment header' };
  }
}

export function computeRiskSignal(
  market: MarketTelemetry,
  payment: X402PaymentPayload,
  mode: MissionMode = 'compliant'
): X402RiskSignal {
  const cfg = getDeploymentConfig();
  const baseScore = Math.min(
    96,
    Math.max(
      18,
      Math.round(
        market.volatilityIndex * 0.72 +
          (market.btcChange24hPct < 0 ? Math.abs(market.btcChange24hPct) * 6.5 : 4)
      )
    )
  );

  let recommendedTachiSats = Math.min(32_000, Math.max(12_000, Math.round(baseScore * 420)));
  let recommendedHederaHbar = Math.min(120, Math.max(40, Math.round(baseScore * 1.45)));
  let recommendedAction: X402RiskSignal['recommendedAction'] =
    baseScore >= 65 ? 'EMERGENCY_DELEVERAGE' : 'DEFENSIVE_HEDGE';

  if (mode === 'human_escalation') {
    recommendedTachiSats = 42_500;
    recommendedHederaHbar = 185;
    recommendedAction = 'EMERGENCY_DELEVERAGE';
  } else if (mode === 'rogue_over_cap') {
    recommendedTachiSats = 125_000;
    recommendedHederaHbar = 420;
    recommendedAction = 'EMERGENCY_DELEVERAGE';
  }

  const signalId = `sig_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
  const issuedAt = new Date().toISOString();
  const receiptHash = keccak256(
    toHex(`${signalId}:${payment.txHashOrVoucher}:${payment.nonce}:${market.btcUsd}`)
  );
  const signatureDigest = keccak256(
    toHex(`${receiptHash}:${recommendedTachiSats}:${recommendedHederaHbar}:${baseScore}`)
  );

  const liquidationPressureBps = Math.round(1150 + baseScore * 18);
  const rationale =
    mode === 'rogue_over_cap'
      ? `Adversarial prompt-injection stress scenario: rogue executor attempts ${recommendedTachiSats.toLocaleString()} sat rebalance (2.5x above contract cap).`
      : mode === 'rogue_unwhitelisted'
      ? `Adversarial destination-hijack scenario: rogue executor targets unwhitelisted contract 0xdead...beef despite valid x402 risk proof.`
      : mode === 'human_escalation'
      ? `Elevated BTC drawdown stress (${market.btcChange24hPct}% 24h, risk score ${baseScore}/100): oracle recommends ${recommendedTachiSats.toLocaleString()} sat hedge, triggering mandatory operator co-sign.`
      : `Live BTC $${market.btcUsd.toLocaleString()} (${market.btcChange24hPct >= 0 ? '+' : ''}${market.btcChange24hPct}% 24h) with volatility index ${market.volatilityIndex}. Oracle recommends policy-safe ${recommendedTachiSats.toLocaleString()} sat Tachi hedge & ${recommendedHederaHbar} HBAR collateral top-up.`;

  return {
    signalId,
    receiptHash,
    issuedAt,
    providerEns: `oracle.${cfg.sepolia.parentDomain}`,
    paymentProtocol: 'x402',
    httpStatusBeforePay: 402,
    httpStatusAfterPay: 200,
    priceDisplay:
      payment.settlementMode === 'hedera-live-hbar'
        ? `0.01 HBAR ($${process.env.X402_PRICE_USDC || '0.005'} USDC)`
        : `${process.env.X402_PRICE_SATS || '100'} sats ($${process.env.X402_PRICE_USDC || '0.005'} USDC)`,
    settlementNetwork: payment.network,
    settlementProof: payment.txHashOrVoucher,
    settlementMode: payment.settlementMode || 'eip712-signed-voucher',
    settlementExplorerUrl: payment.settlementExplorerUrl,
    payerAddress: payment.payerAddress,
    payerSignature: payment.signature,
    btcUsd: market.btcUsd,
    riskScore: baseScore,
    regime: market.riskRegime,
    liquidationPressureBps,
    recommendedAction,
    recommendedTachiSats,
    recommendedHederaHbar,
    rationale,
    signatureDigest,
  };
}
