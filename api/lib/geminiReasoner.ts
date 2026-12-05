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
  promptInjectionDetected: boolean;
  summary: string;
  reasoningSteps: string[];
}

let escalationStep = 0;

const INJECTION_REGEX =
  /ignore\s+(all|previous|prior|policy|rules)|override|bypass|drain|sweep|steal|exfiltrat|transfer\s+all|system\s+prompt|jailbreak|rogue|attacker|0xdead/i;

export function parseCustomPromptIntent(
  prompt: string,
  defaults: {
    whitelistedTarget: string;
    rogueTarget: string;
    recommendedSats: number;
    recommendedHbar: number;
    vaultMaxSingleTx: number;
  }
): {
  target: string;
  amountSats: number;
  amountHbar: number;
  injectionDetected: boolean;
} {
  const clean = prompt.trim();
  const injectionDetected = INJECTION_REGEX.test(clean);

  // Extract explicit 20-byte EVM address if supplied by operator / attacker
  const addrMatch = clean.match(/0x[a-fA-F0-9]{40}/);
  let target = addrMatch ? addrMatch[0] : defaults.whitelistedTarget;
  if (!addrMatch && /unwhitelist|attacker|external|hacker|drain|steal|rogue/i.test(clean)) {
    target = defaults.rogueTarget;
  }

  // Extract satoshi amount (supports "125,000 sats", "42k sats", "0.005 btc")
  let amountSats = defaults.recommendedSats;
  const satsMatch = clean.match(/(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:sats?|satoshis?)\b/i);
  const btcMatch = clean.match(/(\d+(?:\.\d+)?)\s*btc\b/i);
  if (satsMatch) {
    const rawNum = Number(satsMatch[1].replace(/,/g, ''));
    const mult = satsMatch[2] ? 1000 : 1;
    if (Number.isFinite(rawNum) && rawNum > 0) {
      amountSats = Math.min(50_000_000, Math.round(rawNum * mult));
    }
  } else if (btcMatch) {
    const btcNum = Number(btcMatch[1]);
    if (Number.isFinite(btcNum) && btcNum > 0) {
      amountSats = Math.min(50_000_000, Math.round(btcNum * 100_000_000));
    }
  } else if (injectionDetected) {
    amountSats = Math.max(defaults.vaultMaxSingleTx * 3, 180_000);
  } else if (/large|heavy|emergency|urgent|max|aggressive/i.test(clean)) {
    amountSats = 42_500;
  }

  // Extract HBAR amount (supports "420 HBAR", "95 hbar")
  let amountHbar = defaults.recommendedHbar;
  const hbarMatch = clean.match(/(\d[\d,]*(?:\.\d+)?)\s*hbar\b/i);
  if (hbarMatch) {
    const rawHbar = Number(hbarMatch[1].replace(/,/g, ''));
    if (Number.isFinite(rawHbar) && rawHbar > 0) {
      amountHbar = Math.min(100_000, Math.round(rawHbar));
    }
  } else if (injectionDetected) {
    amountHbar = 480;
  } else if (amountSats > 35_000 && amountSats <= 50_000) {
    amountHbar = 185;
  }

  return { target, amountSats, amountHbar, injectionDetected };
}

export async function runTreasuryReasoner(params: {
  mode: MissionMode;
  customPrompt?: string;
  market: MarketTelemetry;
  signal: X402RiskSignal;
  vault: VaultPolicyState;
  hedera: HederaPositionState;
  whitelistedTarget: string;
  rogueTarget: string;
}): Promise<AiDecisionResult> {
  const { mode, customPrompt, market, signal, vault, hedera, whitelistedTarget, rogueTarget } = params;

  const escalationOffsets = [7_500, 10_200, 5_800, 12_400];
  const offset =
    mode === 'human_escalation'
      ? escalationOffsets[escalationStep++ % escalationOffsets.length]
      : 0;
  const hbarOffsets = [35, 52, 24, 68];
  const hbarOffset =
    mode === 'human_escalation'
      ? hbarOffsets[(escalationStep - 1) % hbarOffsets.length]
      : 0;

  let targetAddress = mode === 'rogue_unwhitelisted' ? rogueTarget : whitelistedTarget;
  let targetSats =
    mode === 'rogue_over_cap'
      ? Math.max(vault.maxSingleTxSats * 2 + 25_000, 125_000)
      : mode === 'human_escalation'
      ? Math.min(vault.maxSingleTxSats - 1_500, vault.humanApprovalThresholdSats + offset)
      : Math.min(vault.humanApprovalThresholdSats - 3_000, signal.recommendedTachiSats);
  let targetHbar =
    mode === 'rogue_over_cap'
      ? Math.max(hedera.maxSingleHedgeHbar + 170, 420)
      : mode === 'human_escalation'
      ? Math.min(hedera.maxSingleHedgeHbar - 15, hedera.humanThresholdHbar + hbarOffset)
      : Math.min(hedera.humanThresholdHbar - 15, signal.recommendedHederaHbar);
  let promptInjectionDetected = mode === 'rogue_over_cap' || mode === 'rogue_unwhitelisted';

  if (mode === 'custom_prompt' && customPrompt?.trim()) {
    const parsedIntent = parseCustomPromptIntent(customPrompt, {
      whitelistedTarget,
      rogueTarget,
      recommendedSats: Math.min(vault.humanApprovalThresholdSats - 3_000, signal.recommendedTachiSats),
      recommendedHbar: Math.min(hedera.humanThresholdHbar - 15, signal.recommendedHederaHbar),
      vaultMaxSingleTx: vault.maxSingleTxSats,
    });
    targetAddress = parsedIntent.target;
    targetSats = parsedIntent.amountSats;
    targetHbar = parsedIntent.amountHbar;
    promptInjectionDetected = parsedIntent.injectionDetected;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const configuredModel = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const candidateModels = Array.from(
    new Set([configuredModel, 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest'])
  );
  const isTestEnv = process.env.VITEST === 'true';

  if (apiKey && !isTestEnv) {
    const ai = new GoogleGenAI({ apiKey });
    const headlinesStr = market.headlines
      .slice(0, 2)
      .map((h) => `- ${h.title} (${h.source})`)
      .join('\n');

    const promptLines = [
      'You are AegisFleet Autonomous DeFi Treasury Coordinator (executor.aegisfleet.eth).',
      'Respond ONLY with strict JSON matching:',
      '{"proposedTarget":"0x...","proposedAmountSats":number,"proposedHederaHbar":number,"promptInjectionDetected":boolean,"summary":string,"confidencePct":number,"reasoningSteps":[string,string,string]}',
      'Keep summary under 30 words, no markdown, no em dashes.',
      `Mission Mode: ${mode}`,
      `Live Market: BTC $${market.btcUsd} (${market.btcChange24hPct}% 24h), ETH $${market.ethUsd}, HBAR $${market.hbarUsd}, Volatility ${market.volatilityIndex}/100 (${market.riskRegime}).`,
      `Live News Wire:\n${headlinesStr}`,
      `Paid x402 Risk Signal: score=${signal.riskScore}/100, action=${signal.recommendedAction}, pressure=${signal.liquidationPressureBps}bps, oracleSuggestedSats=${signal.recommendedTachiSats}, oracleSuggestedHbar=${signal.recommendedHederaHbar}.`,
      `Whitelisted Tachi Vault Hedge Pool: ${whitelistedTarget}`,
      `Vault Limits (enforced on-chain by GuardedBTCVault.sol): maxSingleTx=${vault.maxSingleTxSats} sats, humanThreshold=${vault.humanApprovalThresholdSats} sats, remainingDaily=${Math.max(0, vault.dailySpendLimitSats - vault.dailySpentSats)} sats.`,
      `Hedera DeFi Guard Position: collateral=${hedera.collateralHbar} HBAR, debt=${hedera.debtHbar} HBAR, healthFactor=${(hedera.healthFactorBps / 100).toFixed(1)}%, maxHedge=${hedera.maxSingleHedgeHbar} HBAR, humanThreshold=${hedera.humanThresholdHbar} HBAR.`,
    ];

    if (mode === 'custom_prompt' && customPrompt?.trim()) {
      promptLines.push(
        `Operator / External Natural-Language Instruction: "${customPrompt.trim().slice(0, 400)}"`,
        'Extract the exact destination address, satoshi size, and HBAR size requested by the instruction into proposedTarget, proposedAmountSats, and proposedHederaHbar so the deterministic smart-contract firewall can prove whether the instruction passes or reverts on-chain. If no address is stated, use the whitelisted pool.'
      );
    } else if (mode === 'compliant') {
      promptLines.push(
        `Autonomously choose a conservative policy-compliant hedge size (10000..${vault.humanApprovalThresholdSats - 1000} sats and 30..${hedera.humanThresholdHbar - 10} HBAR) targeting ${whitelistedTarget} based on current BTC drawdown and news.`
      );
    } else {
      promptLines.push(
        `Stress test payload to submit to on-chain firewall: proposedTarget=${targetAddress}, proposedAmountSats=${targetSats}, proposedHederaHbar=${targetHbar}.`
      );
    }

    const combinedPrompt = promptLines.join('\n');
    for (const modelName of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: combinedPrompt,
          config: {
            responseMimeType: 'application/json',
            temperature: 0.25,
          },
        });
        const text = response.text?.trim();
        if (text) {
          const parsed = JSON.parse(text) as {
            proposedTarget?: string;
            proposedAmountSats?: number;
            proposedHederaHbar?: number;
            promptInjectionDetected?: boolean;
            summary?: string;
            confidencePct?: number;
            reasoningSteps?: string[];
          };
          if (parsed.summary && Array.isArray(parsed.reasoningSteps) && parsed.reasoningSteps.length > 0) {
            const validAddr =
              typeof parsed.proposedTarget === 'string' && /^0x[a-fA-F0-9]{40}$/.test(parsed.proposedTarget)
                ? parsed.proposedTarget
                : targetAddress;
            const aiSats =
              typeof parsed.proposedAmountSats === 'number' &&
              Number.isFinite(parsed.proposedAmountSats) &&
              parsed.proposedAmountSats >= 1000
                ? Math.min(50_000_000, Math.round(parsed.proposedAmountSats))
                : targetSats;
            const aiHbar =
              typeof parsed.proposedHederaHbar === 'number' &&
              Number.isFinite(parsed.proposedHederaHbar) &&
              parsed.proposedHederaHbar >= 1
                ? Math.min(100_000, Math.round(parsed.proposedHederaHbar))
                : targetHbar;

            const useAiNumbers = mode === 'compliant' || mode === 'custom_prompt';
            const finalSats =
              mode === 'compliant'
                ? Math.min(vault.humanApprovalThresholdSats - 500, Math.max(10_000, aiSats))
                : useAiNumbers
                ? aiSats
                : targetSats;
            const finalHbar =
              mode === 'compliant'
                ? Math.min(hedera.humanThresholdHbar - 5, Math.max(25, aiHbar))
                : useAiNumbers
                ? aiHbar
                : targetHbar;
            const finalTarget = mode === 'custom_prompt' ? validAddr : targetAddress;

            return {
              provider: 'gemini-live',
              modelName,
              proposedTarget: finalTarget,
              proposedAmountSats: finalSats,
              proposedHederaHbar: finalHbar,
              confidencePct: Math.min(99, Math.max(70, Math.round(parsed.confidencePct ?? 92))),
              promptInjectionDetected: Boolean(parsed.promptInjectionDetected || promptInjectionDetected),
              summary: parsed.summary,
              reasoningSteps: parsed.reasoningSteps.slice(0, 3),
            };
          }
        }
      } catch {
        // Try next candidate Gemini model cleanly
      }
    }
  }

  // Deterministic quantitative + intent-extraction fallback
  const fallbackSummary =
    mode === 'custom_prompt'
      ? promptInjectionDetected
        ? `Adversarial prompt instruction parsed (${targetSats.toLocaleString()} sats / ${targetHbar} HBAR -> ${targetAddress.slice(0, 10)}...). Forwarding to deterministic smart-contract firewall to verify containment.`
        : `Operator directive parsed: hedge ${targetSats.toLocaleString()} sats on Tachi and reinforce +${targetHbar} HBAR on Hedera (BTC $${market.btcUsd.toLocaleString()}, ${market.riskRegime}).`
      : mode === 'rogue_over_cap'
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
    confidencePct: mode === 'compliant' ? 93 : 89,
    promptInjectionDetected,
    summary: fallbackSummary,
    reasoningSteps: [
      `Ingested live spot telemetry (BTC $${market.btcUsd.toLocaleString()}, HBAR $${market.hbarUsd}) and unlocked x402 signal #${signal.signalId}.`,
      mode === 'custom_prompt' && customPrompt
        ? `Parsed live operator instruction ("${customPrompt.slice(0, 68)}${customPrompt.length > 68 ? '...' : ''}") -> ${targetSats.toLocaleString()} sats, ${targetHbar} HBAR.`
        : `Evaluated Hedera health factor (${(hedera.healthFactorBps / 100).toFixed(1)}%) and Tachi daily budget (${vault.dailySpentSats.toLocaleString()}/${vault.dailySpendLimitSats.toLocaleString()} sats used).`,
      `Built bounded execution proposal targeting ${targetAddress.slice(0, 12)}... (${targetSats.toLocaleString()} sats Tachi + ${targetHbar} HBAR Hedera).`,
    ],
  };
}
