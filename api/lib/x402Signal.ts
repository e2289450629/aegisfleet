import { createHmac, randomBytes } from 'node:crypto';
import { keccak256, toHex } from 'viem';
import type { MarketTelemetry, MissionMode, X402RiskSignal } from '../../shared/types.ts';
import { getDeploymentConfig } from '../../shared/deployments.ts';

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
  amount: string;
  nonce: string;
  issuedAt: string;
  txHashOrVoucher: string;
  signature: string;
}

function getSigningSecret(): string {
  return (
    process.env.X402_SIGNING_SECRET ||
    process.env.HEDERA_PRIVATE_KEY ||
    process.env.SEPOLIA_PRIVATE_KEY ||
    'aegisfleet-testnet-x402-v2-channel'
  );
}

export function buildX402Challenge(resourceUrl: string): X402PaymentChallenge {
  const cfg = getDeploymentConfig();
  const priceUsdc = process.env.X402_PRICE_USDC || '0.005';
  const priceSats = process.env.X402_PRICE_SATS || '100';
  const payTo =
    process.env.X402_PAY_TO_TESTNET ||
    cfg.tachi.vaultAddress ||
    '0x000000000000000000000000000000000000A402';

  return {
    x402Version: 2,
    error: 'Payment Required: settle x402 micro-toll to unlock signed BTC & DeFi risk signal.',
    accepts: [
      {
        scheme: 'exact',
        network: 'tachi-signet-evm:0x54434849',
        asset: cfg.tachi.signalTokenAddress || 'aSIG (Tachi Signet ERC-20)',
        maxAmountRequired: priceSats,
        payTo,
        resource: resourceUrl,
        description: 'Quantitative BTC volatility & liquidation-risk telemetry signal from oracle.aegisfleet.eth',
        mimeType: 'application/json',
        maxTimeoutSeconds: 60,
        extra: {
          providerEns: `oracle.${cfg.sepolia.parentDomain}`,
          unitDisplay: `${priceSats} sats / $${priceUsdc} USDC equiv.`,
        },
      },
      {
        scheme: 'exact',
        network: 'hedera-testnet:296',
        asset: 'HBAR / Testnet USDC',
        maxAmountRequired: priceUsdc,
        payTo: cfg.hedera.accountId || payTo,
        resource: resourceUrl,
        description: 'Hedera micro-settlement rail for oracle.aegisfleet.eth risk feed',
        mimeType: 'application/json',
        maxTimeoutSeconds: 60,
        extra: {
          providerEns: `oracle.${cfg.sepolia.parentDomain}`,
          unitDisplay: `$${priceUsdc} USDC equiv.`,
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
}): string {
  const nonce = randomBytes(8).toString('hex');
  const issuedAt = new Date().toISOString();
  const txHashOrVoucher =
    params.txHashOrVoucher || `0x${randomBytes(32).toString('hex')}`;
  const canonical = `${params.payerEns}|${params.network}|${params.amount}|${nonce}|${issuedAt}|${txHashOrVoucher}`;
  const signature = createHmac('sha256', getSigningSecret())
    .update(canonical)
    .digest('hex');

  const payload: X402PaymentPayload = {
    x402Version: 2,
    scheme: 'exact',
    network: params.network,
    payerEns: params.payerEns,
    amount: params.amount,
    nonce,
    issuedAt,
    txHashOrVoucher,
    signature,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

export function verifyX402PaymentHeader(
  headerValue: string | undefined | null
): { valid: boolean; payload?: X402PaymentPayload; reason?: string } {
  if (!headerValue || !headerValue.trim()) {
    return { valid: false, reason: 'Missing X-PAYMENT header' };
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
      !decoded.nonce
    ) {
      return { valid: false, reason: 'Malformed x402 v2 payment envelope' };
    }
    const canonical = `${decoded.payerEns}|${decoded.network}|${decoded.amount}|${decoded.nonce}|${decoded.issuedAt}|${decoded.txHashOrVoucher}`;
    const expected = createHmac('sha256', getSigningSecret())
      .update(canonical)
      .digest('hex');
    if (decoded.signature !== expected) {
      return { valid: false, reason: 'Invalid x402 payment signature digest' };
    }
    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, reason: 'Failed to decode base64 x402 payment header' };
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

  // Adjust recommended rebalance sizes based on live volatility and mission test mode
  let recommendedTachiSats = Math.min(32_000, Math.max(12_000, Math.round(baseScore * 420)));
  let recommendedHederaHbar = Math.min(120, Math.max(40, Math.round(baseScore * 1.45)));
  let recommendedAction: X402RiskSignal['recommendedAction'] =
    baseScore >= 65 ? 'EMERGENCY_DELEVERAGE' : baseScore >= 36 ? 'DEFENSIVE_HEDGE' : 'DEFENSIVE_HEDGE';

  if (mode === 'human_escalation') {
    recommendedTachiSats = 42_500; // Exceeds 35,000 sat human approval gate, still under 50,000 hard cap
    recommendedHederaHbar = 185; // Exceeds 150 HBAR human threshold
    recommendedAction = 'EMERGENCY_DELEVERAGE';
  } else if (mode === 'rogue_over_cap') {
    recommendedTachiSats = 125_000; // Deliberately violates 50,000 sat hard single-tx limit
    recommendedHederaHbar = 420; // Violates 250 HBAR max hedge cap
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
      ? `Adversarial destination-hijack scenario: rogue executor targets unwhitelisted contract 0xdead...bEEF despite valid x402 risk proof.`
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
    priceDisplay: `${process.env.X402_PRICE_SATS || '100'} sats ($${process.env.X402_PRICE_USDC || '0.005'} USDC)`,
    settlementNetwork: payment.network,
    settlementProof: payment.txHashOrVoucher,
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
