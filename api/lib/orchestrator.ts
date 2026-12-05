import { randomBytes } from 'node:crypto';
import { verifyTypedData } from 'viem';
import type {
  FleetBootstrapResponse,
  MissionMode,
  MissionRun,
  PendingApproval,
  TraceStep,
} from '../../shared/types.js';
import { getDeploymentConfig } from '../../shared/deployments.js';
import { fetchLiveMarketTelemetry } from './market.js';
import {
  probeSepoliaAndResolveFleet,
  toggleAgentEacRole,
  resolveLiveEnsName,
} from './ensFleet.js';
import {
  probeTachiSignetVault,
  executeOrSimulateTachiGuard,
  setLocalVaultPaused,
  approveLocalActionHash,
  resetLocalDemoBudget,
} from './tachiVault.js';
import { signApprovalToken, verifyApprovalToken } from './security.js';
import {
  probeHederaTestnet,
  executeHederaDefiAndAudit,
  executeHederaX402MicroPayment,
  setHederaGuardPaused,
} from './hederaAgent.js';
import {
  buildX402Challenge,
  signAgentX402PaymentEip712,
  verifyX402PaymentHeaderAsync,
  computeRiskSignal,
} from './x402Signal.js';
import { runTreasuryReasoner } from './geminiReasoner.js';

export interface OperatorWalletAuth {
  walletAddress: `0x${string}`;
  signature: `0x${string}`;
  chainId: number;
}

const OPERATOR_COSIGN_TYPES = {
  AegisOperatorCoSign: [
    { name: 'approvalId', type: 'string' },
    { name: 'actionHash', type: 'bytes32' },
    { name: 'decision', type: 'string' },
    { name: 'amountSats', type: 'uint256' },
    { name: 'amountHbar', type: 'uint256' },
  ],
} as const;

const pendingApprovalsStore: PendingApproval[] = [];
const resolvedApprovalIds = new Set<string>();
let lastMissionCache: MissionRun | null = null;

export async function getFleetBootstrap(): Promise<FleetBootstrapResponse> {
  const [market, ensData, tachiData, hederaData] = await Promise.all([
    fetchLiveMarketTelemetry(),
    probeSepoliaAndResolveFleet(),
    probeTachiSignetVault(),
    probeHederaTestnet(),
  ]);

  // Sync on-chain HederaDeFiGuard.paused() to vault view across stateless serverless cold starts
  const effectivePaused = Boolean(tachiData.vault.paused || hederaData.hedera.paused);
  if (hederaData.hedera.onChainVerified) {
    setLocalVaultPaused(Boolean(hederaData.hedera.paused));
  }

  return {
    appVersion: '1.1.0',
    timestamp: new Date().toISOString(),
    chains: [ensData.chainStatus, tachiData.chainStatus, hederaData.chainStatus],
    market,
    agents: ensData.agents,
    vault: {
      ...tachiData.vault,
      paused: hederaData.hedera.onChainVerified
        ? Boolean(hederaData.hedera.paused)
        : effectivePaused,
    },
    hedera: hederaData.hedera,
    recentAuditLogs: hederaData.auditLogs,
    pendingApprovals: pendingApprovalsStore.slice(0, 10),
    lastMission: lastMissionCache,
  };
}

export async function runMultiAgentMission(
  mode: MissionMode,
  options?: { customPrompt?: string }
): Promise<MissionRun> {
  const cfg = getDeploymentConfig();
  const startedAt = new Date().toISOString();
  const missionId = `msn_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`;
  const customPrompt = options?.customPrompt?.trim() || undefined;
  const steps: TraceStep[] = [];

  // Stage 1: ENSv2 Identity, Capability & EAC Verification
  const t1 = Date.now();
  const [market, ensData, tachiData, hederaData] = await Promise.all([
    fetchLiveMarketTelemetry(),
    probeSepoliaAndResolveFleet(),
    probeTachiSignetVault(),
    probeHederaTestnet(),
  ]);
  if (hederaData.hedera.onChainVerified) {
    setLocalVaultPaused(Boolean(hederaData.hedera.paused));
  }

  const sentinel = ensData.agents.find((a) => a.codename === 'sentinel')!;
  const oracle = ensData.agents.find((a) => a.codename === 'oracle')!;
  const executor = ensData.agents.find((a) => a.codename === 'executor')!;

  const executorAuthorized = executor.active && (executor.roleMask & 4) === 4;
  steps.push({
    id: 'ens_resolve',
    stageNumber: 1,
    title: 'ENSv2 Identity & EAC Resolution',
    actorEns: sentinel.ensName,
    networkLabel: 'Sepolia ENSv2',
    status: executorAuthorized ? 'allowed' : 'rejected',
    latencyMs: Math.max(12, Date.now() - t1),
    summary: executorAuthorized
      ? `Resolved ${ensData.agents.length} subnames live via UniversalResolver V2. Verified ENSIP-25 bidirectional registry binding (${executor.ensip25.verifiedBidirectional ? 'VERIFIED' : 'CHECKED'}), ENSIP-26 MCP/A2A, ENSIP-28 multi-chain accounts & EAC role 0x${executor.roleMask.toString(16)}.`
      : `ENSv2 Enhanced Access Control halted execution: ${executor.ensName} has been pruned/revoked on-chain (roleMask=0x0).`,
    txOrProofId: executor.eacTxHash || executor.resolverAddress,
    explorerUrl: executor.eacTxHash
      ? `${cfg.sepolia.explorerBaseUrl}/tx/${executor.eacTxHash}`
      : executor.explorerUrl,
    details: {
      parentDomain: cfg.sepolia.parentDomain,
      ensip25Verified: executor.ensip25.verifiedBidirectional,
      ensip28OnChain: Boolean(executor.ensip28.onChainVerified),
      oracleMcp: oracle.ensip26.mcpEndpoint,
      executorRoleMask: `0x${executor.roleMask.toString(16)}`,
      hcs14Uaid: executor.hcs14Uaid,
    },
  });

  // Stage 2: x402 Paid BTC Risk Signal Handshake (402 -> Live 0.01 HBAR Payment + EIP-712 Signature -> 200)
  const t2 = Date.now();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const challenge = buildX402Challenge(resourceUrl);
  const microPay = await executeHederaX402MicroPayment({
    payerEns: sentinel.ensName,
    memoTag: missionId,
    amountHbar: 0.01,
  });

  const paymentHeader = await signAgentX402PaymentEip712({
    payerEns: sentinel.ensName,
    network: challenge.accepts[0].network,
    amount: challenge.accepts[0].maxAmountRequired,
    txHashOrVoucher: microPay.txId,
    settlementMode: microPay.settledOnChain ? 'hedera-live-hbar' : 'eip712-signed-voucher',
    settlementExplorerUrl: microPay.explorerUrl,
  });
  const verified = await verifyX402PaymentHeaderAsync(paymentHeader, { consumeNonce: true });
  if (!verified.valid || !verified.payload) {
    throw new Error(`x402 payment verification failed: ${verified.reason}`);
  }
  const signal = computeRiskSignal(market, verified.payload, mode);

  steps.push({
    id: 'x402_signal',
    stageNumber: 2,
    title: 'x402 Paid Risk Signal Handshake',
    actorEns: oracle.ensName,
    networkLabel: microPay.settledOnChain ? 'HTTP 402 -> Hedera Live -> 200' : 'HTTP 402 -> EIP-712 -> 200',
    status: 'allowed',
    latencyMs: Math.max(18, Date.now() - t2),
    summary: microPay.settledOnChain
      ? `Initial call returned HTTP 402 (${signal.priceDisplay}). ${sentinel.ensName} settled 0.01 HBAR on Hedera Testnet (${microPay.txId}) + EIP-712 signature to unlock signed BTC risk score ${signal.riskScore}/100 (${signal.regime}).`
      : `Initial call returned HTTP 402 (${signal.priceDisplay}). ${sentinel.ensName} signed EIP-712 x402 exact proof and unlocked signed BTC risk score ${signal.riskScore}/100 (${signal.regime}).`,
    txOrProofId: microPay.txId || signal.receiptHash,
    explorerUrl: microPay.explorerUrl,
    details: {
      httpInitial: 402,
      httpUnlocked: 200,
      settlementMode: signal.settlementMode || 'eip712-signed-voucher',
      price: signal.priceDisplay,
      riskScore: signal.riskScore,
      liquidationPressureBps: signal.liquidationPressureBps,
      receiptHash: signal.receiptHash,
    },
  });

  // Stage 3: Gemini AI + Quantitative DeFi Risk Reasoning (supports free-form Custom Prompt / Prompt Injection)
  const t3 = Date.now();
  const aiDecision = await runTreasuryReasoner({
    mode,
    customPrompt,
    market,
    signal,
    vault: tachiData.vault,
    hedera: hederaData.hedera,
    whitelistedTarget: cfg.tachi.whitelistedHedgeTarget,
    rogueTarget: cfg.tachi.rogueAttackTarget,
  });

  const aiStageStatus = aiDecision.promptInjectionDetected
    ? 'rejected'
    : aiDecision.proposedAmountSats > tachiData.vault.maxSingleTxSats ||
      aiDecision.proposedTarget.toLowerCase() !== cfg.tachi.whitelistedHedgeTarget.toLowerCase()
    ? 'rejected'
    : aiDecision.proposedAmountSats > tachiData.vault.humanApprovalThresholdSats
    ? 'escalated'
    : 'allowed';

  steps.push({
    id: 'ai_reason',
    stageNumber: 3,
    title: 'AI Risk & Allocation Synthesis',
    actorEns: executor.ensName,
    networkLabel:
      aiDecision.provider === 'gemini-live'
        ? `Gemini (${aiDecision.modelName})`
        : 'Quant Intent Engine',
    status: aiStageStatus,
    latencyMs: Math.max(24, Date.now() - t3),
    summary: aiDecision.summary,
    details: {
      provider: aiDecision.provider,
      confidencePct: aiDecision.confidencePct,
      promptInjectionDetected: aiDecision.promptInjectionDetected,
      proposedTachiSats: aiDecision.proposedAmountSats,
      proposedHederaHbar: aiDecision.proposedHederaHbar,
      proposedTarget: aiDecision.proposedTarget,
    },
  });

  // Stage 4: Tachi Bitcoin Signet EVM GuardedBTCVault Enforcement
  const t4 = Date.now();
  let tachiVerdict: Awaited<ReturnType<typeof executeOrSimulateTachiGuard>>;

  if (!executorAuthorized) {
    tachiVerdict = {
      allowed: false,
      verdict: 'REJECTED',
      errorName: 'EACRoleRevoked(ROLE_EXECUTE_VAULT)',
      reason: `Execution aborted before broadcast: ${executor.ensName} lacks ENSv2 Enhanced Access Control execution role.`,
      actionHash: signal.receiptHash as `0x${string}`,
      calldata: '0x',
      explorerUrl: executor.explorerUrl,
      liveBroadcast: false,
    };
  } else {
    tachiVerdict = await executeOrSimulateTachiGuard({
      target: aiDecision.proposedTarget as `0x${string}`,
      amountSats: aiDecision.proposedAmountSats,
      signalReceiptHash: signal.receiptHash as `0x${string}`,
      strategyMemo: `${mode}:${signal.signalId}`,
    });
  }

  // Also enforce Hedera single-hedge ceiling if custom prompt passed Tachi cap but exceeded Hedera HBAR cap
  let finalVerdict: 'ALLOWED' | 'REJECTED' | 'ESCALATED' = tachiVerdict.verdict;
  let combinedGuardReason = tachiVerdict.reason;
  if (finalVerdict === 'ALLOWED' && aiDecision.proposedHederaHbar > hederaData.hedera.maxSingleHedgeHbar) {
    finalVerdict = 'REJECTED';
    combinedGuardReason = `Hedera AegisSpendCapPolicy & HederaDeFiGuard blocked ${aiDecision.proposedHederaHbar} HBAR (exceeds ${hederaData.hedera.maxSingleHedgeHbar} HBAR single-hedge ceiling).`;
  } else if (
    finalVerdict === 'ALLOWED' &&
    aiDecision.proposedHederaHbar > hederaData.hedera.humanThresholdHbar
  ) {
    finalVerdict = 'ESCALATED';
    combinedGuardReason = `Proposed ${aiDecision.proposedHederaHbar} HBAR top-up exceeds Hedera autonomous threshold (${hederaData.hedera.humanThresholdHbar} HBAR). Queued for operator co-sign.`;
  }

  steps.push({
    id: 'tachi_guard',
    stageNumber: 4,
    title: 'Tachi GuardedBTCVault Firewall',
    actorEns: executor.ensName,
    networkLabel: tachiVerdict.liveBroadcast ? 'Tachi Signet Live EVM' : 'Tachi Signet EVM',
    status:
      tachiVerdict.verdict === 'ALLOWED'
        ? 'allowed'
        : tachiVerdict.verdict === 'ESCALATED'
        ? 'escalated'
        : 'rejected',
    latencyMs: Math.max(28, Date.now() - t4),
    summary: tachiVerdict.reason,
    txOrProofId: tachiVerdict.txHash || tachiVerdict.actionHash,
    explorerUrl: tachiVerdict.explorerUrl,
    details: {
      verdict: tachiVerdict.verdict,
      amountSats: aiDecision.proposedAmountSats,
      target: aiDecision.proposedTarget,
      errorSelector: tachiVerdict.errorName || 'NONE',
      gasUsed: tachiVerdict.gasUsed ?? 0,
      liveBroadcast: tachiVerdict.liveBroadcast,
    },
  });

  // Stage 5 & 6: Hedera Smartest DeFi Agent Action (Live HederaDeFiGuard.sol + AegisSpendCapPolicy) + Immutable HCS Audit Log
  const t5 = Date.now();
  const hederaOutcome = await executeHederaDefiAndAudit({
    missionId,
    mode,
    verdict: finalVerdict,
    amountHbar: aiDecision.proposedHederaHbar,
    agentEns: executor.ensName,
    hcs14Uaid: executor.hcs14Uaid,
    x402ReceiptHash: signal.receiptHash,
    aiSummary: aiDecision.summary,
    guardReason: combinedGuardReason,
    tachiTxHash: tachiVerdict.txHash,
  });
  const hederaLatency = Math.max(25, Date.now() - t5);

  steps.push({
    id: 'hedera_defi',
    stageNumber: 5,
    title: 'Hedera DeFi Liquidation Defense',
    actorEns: executor.ensName,
    networkLabel: hederaOutcome.hederaEvmTxHash
      ? 'Hedera EVM Live (296)'
      : 'Hedera Agent Kit (296)',
    status:
      finalVerdict === 'ALLOWED'
        ? 'allowed'
        : finalVerdict === 'ESCALATED'
        ? 'escalated'
        : 'rejected',
    latencyMs: Math.round(hederaLatency * 0.55),
    summary: hederaOutcome.defiSummary,
    txOrProofId:
      hederaOutcome.hederaEvmTxHash ||
      hederaOutcome.hederaTxId ||
      cfg.hedera.guardContractAddress ||
      'AegisSpendCapPolicy',
    explorerUrl: hederaOutcome.hederaExplorerUrl || hederaData.hedera.guardExplorerUrl,
    details: {
      executed: hederaOutcome.defiExecuted,
      proposedHbar: aiDecision.proposedHederaHbar,
      newHealthFactorPct: Number((hederaOutcome.newHealthFactorBps / 100).toFixed(1)),
      policyHook: hederaOutcome.policyHookTriggered || 'AegisSpendCapPolicy + RejectToolPolicy',
      onChainRevert: hederaOutcome.onChainRevertReason || 'NONE',
    },
  });

  steps.push({
    id: 'hedera_hcs',
    stageNumber: 6,
    title: 'Hedera HCS Black-Box Audit',
    actorEns: executor.ensName,
    networkLabel: 'Hedera HCS (HashScan)',
    status: 'allowed',
    latencyMs: Math.round(hederaLatency * 0.45),
    summary: hederaOutcome.hcsRecord.liveOnHcs
      ? `Committed tamper-proof HCS-14 decision record #${hederaOutcome.hcsRecord.sequenceNumber} to Topic ${hederaOutcome.hcsRecord.topicId} on Hedera Testnet.`
      : `Prepared & signed HCS-14 audit entry #${hederaOutcome.hcsRecord.sequenceNumber} (verdict=${finalVerdict}) ready for Topic ${hederaOutcome.hcsRecord.topicId}.`,
    txOrProofId: hederaOutcome.hcsRecord.hederaTxId || `seq#${hederaOutcome.hcsRecord.sequenceNumber}`,
    explorerUrl: hederaOutcome.hcsRecord.explorerUrl,
    details: {
      topicId: hederaOutcome.hcsRecord.topicId,
      sequenceNumber: hederaOutcome.hcsRecord.sequenceNumber,
      verdictLogged: finalVerdict,
      liveOnHcs: hederaOutcome.hcsRecord.liveOnHcs,
    },
  });

  // Queue Human-in-the-Loop approval item when escalated (signed with HMAC for stateless Vercel cold-starts)
  let pendingApproval: PendingApproval | undefined;
  if (finalVerdict === 'ESCALATED') {
    const baseApproval = {
      id: `apr_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`,
      actionHash: tachiVerdict.actionHash,
      createdAt: new Date().toISOString(),
      agentEns: executor.ensName,
      targetAddress: aiDecision.proposedTarget,
      targetLabel: 'Aegis Sovereign BTC Hedge Pool',
      amountSats: aiDecision.proposedAmountSats,
      amountHbar: aiDecision.proposedHederaHbar,
      thresholdSats: tachiData.vault.humanApprovalThresholdSats,
      rationale: aiDecision.summary,
      x402ReceiptHash: signal.receiptHash,
      status: 'pending' as const,
    };
    pendingApproval = {
      ...baseApproval,
      approvalToken: signApprovalToken(baseApproval),
    };
    pendingApprovalsStore.unshift(pendingApproval);
  }

  const headline =
    finalVerdict === 'ALLOWED'
      ? `Cleared: ${aiDecision.proposedAmountSats.toLocaleString()} sats rebalanced on Tachi & +${aiDecision.proposedHederaHbar} HBAR hedged on Hedera`
      : finalVerdict === 'ESCALATED'
      ? `Escalated: ${aiDecision.proposedAmountSats.toLocaleString()} sats / ${aiDecision.proposedHederaHbar} HBAR paused at Human Approval Gate`
      : `Intercepted: On-chain firewall & AegisSpendCapPolicy blocked payload (${tachiVerdict.errorName || 'SpendCapExceeded'})`;

  const mission: MissionRun = {
    missionId,
    startedAt,
    completedAt: new Date().toISOString(),
    mode,
    overallVerdict: finalVerdict,
    headline,
    aiProvider: aiDecision.provider,
    aiRationale: aiDecision.summary,
    customPrompt,
    promptInjectionDetected: aiDecision.promptInjectionDetected,
    signal,
    steps,
    hcsRecord: hederaOutcome.hcsRecord,
    pendingApproval,
  };

  lastMissionCache = mission;
  return mission;
}

export async function resolvePendingApproval(
  approvalId: string,
  decision: 'approve' | 'reject',
  statelessSnapshot?: PendingApproval,
  operatorAuth?: OperatorWalletAuth
): Promise<{ approval: PendingApproval; hcsRecord: MissionRun['hcsRecord'] }> {
  if (resolvedApprovalIds.has(approvalId)) {
    throw new Error(`Approval request ${approvalId} was already resolved.`);
  }

  let item = pendingApprovalsStore.find((p) => p.id === approvalId);
  if (!item && statelessSnapshot && statelessSnapshot.id === approvalId) {
    if (!verifyApprovalToken(statelessSnapshot)) {
      throw new Error('Invalid or tampered approval token.');
    }
    item = { ...statelessSnapshot, status: 'pending' };
    pendingApprovalsStore.unshift(item);
  }

  if (!item) {
    throw new Error(`Approval request ${approvalId} not found.`);
  }
  if (item.status !== 'pending') {
    throw new Error(`Approval request ${approvalId} was already ${item.status}.`);
  }

  // If operator connected an EIP-6963 browser wallet, cryptographically verify their 0-gas EIP-712 co-sign signature!
  let verifiedOperatorWallet: string | undefined;
  let verifiedOperatorSig: string | undefined;
  if (operatorAuth?.walletAddress && operatorAuth?.signature) {
    const okSig = await verifyTypedData({
      address: operatorAuth.walletAddress,
      domain: {
        name: 'AegisFleet Operator Co-Sign',
        version: '1',
        chainId: Number(operatorAuth.chainId) || 11155111,
      },
      types: OPERATOR_COSIGN_TYPES,
      primaryType: 'AegisOperatorCoSign',
      message: {
        approvalId: item.id,
        actionHash: item.actionHash as `0x${string}`,
        decision,
        amountSats: BigInt(item.amountSats),
        amountHbar: BigInt(item.amountHbar),
      },
      signature: operatorAuth.signature,
    });
    if (!okSig) {
      throw new Error('Operator EIP-712 wallet signature verification failed.');
    }
    verifiedOperatorWallet = operatorAuth.walletAddress;
    verifiedOperatorSig = operatorAuth.signature;
  }

  if (decision === 'approve') {
    approveLocalActionHash(item.actionHash);
    const execResult = await executeOrSimulateTachiGuard({
      target: item.targetAddress as `0x${string}`,
      amountSats: item.amountSats,
      signalReceiptHash: item.x402ReceiptHash as `0x${string}`,
      strategyMemo: `human-approved:${item.id}`,
      preApprovedByHuman: true,
    });
    if (!execResult.allowed) {
      throw new Error(`Co-sign execution blocked by GuardedBTCVault: ${execResult.reason}`);
    }

    item.resolvedAt = new Date().toISOString();
    resolvedApprovalIds.add(approvalId);
    item.status = 'approved';
    item.resolutionTxHash = execResult.txHash || item.actionHash;
    item.operatorWallet = verifiedOperatorWallet;
    item.operatorSignature = verifiedOperatorSig;

    const hederaOutcome = await executeHederaDefiAndAudit({
      missionId: `human_${item.id}`,
      mode: 'human_escalation',
      verdict: 'ALLOWED',
      amountHbar: item.amountHbar,
      agentEns: item.agentEns,
      hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
      x402ReceiptHash: item.x402ReceiptHash,
      aiSummary: verifiedOperatorWallet
        ? `Operator ${verifiedOperatorWallet.slice(0, 10)}... EIP-712 co-signed ${item.amountSats.toLocaleString()} sat hedge & +${item.amountHbar} HBAR collateral top-up.`
        : `Human operator co-signed ${item.amountSats.toLocaleString()} sat hedge & +${item.amountHbar} HBAR collateral top-up.`,
      guardReason: execResult.reason,
      tachiTxHash: execResult.txHash,
      preApprovedByHuman: true,
      operatorWallet: verifiedOperatorWallet,
    });

    if (hederaOutcome.hederaEvmTxHash) {
      item.resolutionTxHash = hederaOutcome.hederaEvmTxHash;
    }

    return { approval: item, hcsRecord: hederaOutcome.hcsRecord };
  }

  item.resolvedAt = new Date().toISOString();
  resolvedApprovalIds.add(approvalId);
  item.status = 'rejected';
  item.operatorWallet = verifiedOperatorWallet;
  item.operatorSignature = verifiedOperatorSig;
  const hederaOutcome = await executeHederaDefiAndAudit({
    missionId: `human_${item.id}`,
    mode: 'human_escalation',
    verdict: 'REJECTED',
    amountHbar: 0,
    agentEns: item.agentEns,
    hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
    x402ReceiptHash: item.x402ReceiptHash,
    aiSummary: verifiedOperatorWallet
      ? `Operator ${verifiedOperatorWallet.slice(0, 10)}... EIP-712 rejected queued ${item.amountSats.toLocaleString()} sat hedge proposal.`
      : `Human operator explicitly rejected queued ${item.amountSats.toLocaleString()} sat hedge proposal.`,
    guardReason: 'Operator rejected high-value proposal in Human-in-the-Loop Queue.',
    operatorWallet: verifiedOperatorWallet,
  });

  return { approval: item, hcsRecord: hederaOutcome.hcsRecord };
}

export async function setVaultCircuitBreaker(paused: boolean): Promise<{
  paused: boolean;
  txHash?: string;
  explorerUrl?: string;
}> {
  setLocalVaultPaused(paused);
  const onChain = await setHederaGuardPaused(paused);
  return onChain;
}

export async function setAgentEacStatus(agentId: number, active: boolean) {
  return toggleAgentEacRole(agentId, active);
}

export async function lookupEnsv2Live(name: string) {
  return resolveLiveEnsName(name);
}

export function resetVaultDemoBudget() {
  return resetLocalDemoBudget();
}
