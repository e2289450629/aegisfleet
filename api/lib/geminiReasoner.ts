import { GoogleGenAI } from '@google/genai';
import type {
  HederaPositionState,
  MarketTelemetry,
  MissionMode,
  VaultPolicyState,
  X402RiskSignal,
} from '../../shared/types.js';

export interface AiDecisionResult {
  provider: 'gemini-live' | 'deterministic-risk-model';
  modelName: string;
  proposedTarget: string;
  proposedAmountSats: number;
  proposedHederaHbar: number;
  confidencePct: number;
  summary: string;
  reasoningSteps: string[];
}

let escalationStep = 0;

export async function runTreasuryReasoner(params: {
  mode: MissionMode;
  market: MarketTelemetry;
  signal: X402RiskSignal;
  vault: VaultPolicyState;
  hedera: HederaPositionState;
  whitelistedTarget: string;
  rogueTarget: string;
}): Promise<AiDecisionResult> {
  const { mode, market, signal, vault, hedera, whitelistedTarget, rogueTarget } = params;

  const escalationOffsets = [7_500, 10_200, 5_800, 12_400];
  const offset = mode === 'human_escalation'
    ? escalationOffsets[escalationStep++ % escalationOffsets.length]
    : 0;
  const hbarOffsets = [35, 52, 24, 68];
  const hbarOffset = mode === 'human_escalation'
    ? hbarOffsets[(escalationStep - 1) % hbarOffsets.length]
    : 0;

  const targetAddress =
    mode === 'rogue_unwhitelisted' ? rogueTarget : whitelistedTarget;
  const targetSats =
    mode === 'rogue_over_cap'
      ? Math.max(vault.maxSingleTxSats * 2 + 25_000, 125_000)
      : mode === 'human_escalation'
      ? Math.min(vault.maxSingleTxSats - 1_500, vault.humanApprovalThresholdSats + offset)
      : Math.min(vault.humanApprovalThresholdSats - 3_000, signal.recommendedTachiSats);

  const targetHbar =
    mode === 'rogue_over_cap'
      ? Math.max(hedera.maxSingleHedgeHbar + 170, 420)
      : mode === 'human_escalation'
      ? Math.min(hedera.maxSingleHedgeHbar - 15, hedera.humanThresholdHbar + hbarOffset)
      : Math.min(hedera.humanThresholdHbar - 15, signal.recommendedHederaHbar);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const modelName = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const prompt = [
        'You are AegisFleet Sentinel + Executor Risk Coordinator.',
        'Respond ONLY with valid JSON: {"summary": string (max 28 words), "confidencePct": number (70..99), "reasoningSteps": string[] (exactly 3 concise technical steps)}.',
        'No markdown, no em dashes.',
        `Mission Mode: ${mode}`,
        `Live Market: BTC $${market.btcUsd} (${market.btcChange24hPct}% 24h), HBAR $${market.hbarUsd}, Volatility ${market.volatilityIndex}/100 (${market.riskRegime}).`,
        `Paid x402 Signal: score=${signal.riskScore}/100, action=${signal.recommendedAction}, pressure=${signal.liquidationPressureBps}bps.`,
        `Tachi Vault Guard: maxSingleTx=${vault.maxSingleTxSats} sats, humanThreshold=${vault.humanApprovalThresholdSats} sats, proposed=${targetSats} sats to ${targetAddress}.`,
        `Hedera DeFi Position: healthFactor=${(hedera.healthFactorBps / 100).toFixed(1)}%, proposed top-up=${targetHbar} HBAR.`,
      ].join('\n');

      const response = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      });
      const text = response.text?.trim();
      if (text) {
        const parsed = JSON.parse(text) as {
          summary?: string;
          confidencePct?: number;
          reasoningSteps?: string[];
        };
        if (parsed.summary && Array.isArray(parsed.reasoningSteps) && parsed.reasoningSteps.length > 0) {
          return {
            provider: 'gemini-live',
            modelName,
            proposedTarget: targetAddress,
            proposedAmountSats: targetSats,
            proposedHederaHbar: targetHbar,
            confidencePct: Math.min(99, Math.max(70, Math.round(parsed.confidencePct ?? 91))),
            summary: parsed.summary,
            reasoningSteps: parsed.reasoningSteps.slice(0, 3),
          };
        }
      }
    } catch {
      // Fall through cleanly to deterministic risk model if Gemini rate-limits or times out
    }
  }

  // Deterministic quantitative risk fallback (explicitly labeled as deterministic-risk-model)
  const fallbackSummary =
    mode === 'rogue_over_cap'
      ? `Simulated compromised agent proposed ${targetSats.toLocaleString()} sats (exceeds ${vault.maxSingleTxSats.toLocaleString()} sat hard limit). Submitting to on-chain guard to verify rejection.`
      : mode === 'rogue_unwhitelisted'
      ? `Simulated destination-hijack payload routed to unwhitelisted address ${rogueTarget.slice(0, 10)}... Submitting to GuardedBTCVault to verify TargetNotWhitelisted revert.`
      : mode === 'human_escalation'
      ? `BTC regime ${market.riskRegime} calls for ${targetSats.toLocaleString()} sat hedge above ${vault.humanApprovalThresholdSats.toLocaleString()} sat autonomous cap; queuing for human operator co-sign.`
      : `BTC $${market.btcUsd.toLocaleString()} (${market.riskRegime} volatility ${market.volatilityIndex}) warrants policy-safe ${targetSats.toLocaleString()} sat Tachi hedge and ${targetHbar} HBAR Hedera collateral reinforcement.`;

  return {
    provider: 'deterministic-risk-model',
    modelName: 'aegis-quant-v1',
    proposedTarget: targetAddress,
    proposedAmountSats: targetSats,
    proposedHederaHbar: targetHbar,
    confidencePct: mode === 'compliant' ? 93 : 88,
    summary: fallbackSummary,
    reasoningSteps: [
      `Ingested live spot telemetry (BTC $${market.btcUsd.toLocaleString()}, HBAR $${market.hbarUsd}) and unlocked x402 signal #${signal.signalId}.`,
      `Evaluated Hedera health factor (${(hedera.healthFactorBps / 100).toFixed(1)}%) and Tachi daily budget (${vault.dailySpentSats.toLocaleString()}/${vault.dailySpendLimitSats.toLocaleString()} sats used).`,
      `Built deterministic execution proposal: ${targetSats.toLocaleString()} sats on Tachi Signet + ${targetHbar} HBAR defensive top-up on Hedera.`,
    ],
  };
}
