import { randomBytes } from 'node:crypto';
import type {
  FleetBootstrapResponse,
  MissionMode,
  MissionRun,
  PendingApproval,
  TraceStep,
} from '../../shared/types.js';
import { getDeploymentConfig } from '../../shared/deployments.js';
import { fetchLiveMarketTelemetry } from './market.js';
import { probeSepoliaAndResolveFleet, toggleAgentEacRole } from './ensFleet.js';
import {
  probeTachiSignetVault,
  executeOrSimulateTachiGuard,
  setLocalVaultPaused,
  approveLocalActionHash,
  resetLocalDemoBudget,
} from './tachiVault.js';
import { signApprovalToken, verifyApprovalToken } from './security.js';
import { probeHederaTestnet, executeHederaDefiAndAudit } from './hederaAgent.js';
import {
  buildX402Challenge,
  signAgentX402Payment,
  verifyX402PaymentHeader,
  computeRiskSignal,
} from './x402Signal.js';
import { runTreasuryReasoner } from './geminiReasoner.js';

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

  return {
    appVersion: '1.0.0',
    timestamp: new Date().toISOString(),
    chains: [ensData.chainStatus, tachiData.chainStatus, hederaData.chainStatus],
    market,
    agents: ensData.agents,
    vault: tachiData.vault,
    hedera: hederaData.hedera,
    recentAuditLogs: hederaData.auditLogs,
    pendingApprovals: pendingApprovalsStore.slice(0, 10),
    lastMission: lastMissionCache,
  };
}

export async function runMultiAgentMission(mode: MissionMode): Promise<MissionRun> {
  const cfg = getDeploymentConfig();
  const startedAt = new Date().toISOString();
  const missionId = `msn_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`;
  const steps: TraceStep[] = [];

  // Stage 1: ENSv2 Identity, Capability & EAC Verification
  const t1 = Date.now();
  const [market, ensData, tachiData, hederaData] = await Promise.all([
    fetchLiveMarketTelemetry(),
    probeSepoliaAndResolveFleet(),
    probeTachiSignetVault(),
    probeHederaTestnet(),
  ]);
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
      ? `Resolved ${ensData.agents.length} subnames via UniversalResolver V2. Verified ENSIP-25 registry bindings, ENSIP-26 MCP/A2A endpoints & EAC role bitmask (0x${executor.roleMask.toString(16)}).`
      : `ENSv2 Enhanced Access Control halted execution: ${executor.ensName} has been pruned/revoked (roleMask=0x0).`,
    txOrProofId: executor.resolverAddress,
    explorerUrl: executor.explorerUrl,
    details: {
      parentDomain: cfg.sepolia.parentDomain,
      ensip25Verified: executor.ensip25.verifiedBidirectional,
      oracleMcp: oracle.ensip26.mcpEndpoint,
      executorRoleMask: `0x${executor.roleMask.toString(16)}`,
      hcs14Uaid: executor.hcs14Uaid,
    },
  });

  // Stage 2: x402 Paid BTC Risk Signal Handshake (402 -> Pay -> 200)
  const t2 = Date.now();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const challenge = buildX402Challenge(resourceUrl);
  const paymentHeader = signAgentX402Payment({
    payerEns: sentinel.ensName,
    network: challenge.accepts[0].network,
    amount: challenge.accepts[0].maxAmountRequired,
  });
  const verified = verifyX402PaymentHeader(paymentHeader);
  if (!verified.valid || !verified.payload) {
    throw new Error(`x402 payment verification failed: ${verified.reason}`);
  }
  const signal = computeRiskSignal(market, verified.payload, mode);

  steps.push({
    id: 'x402_signal',
    stageNumber: 2,
    title: 'x402 Paid Risk Signal Handshake',
    actorEns: oracle.ensName,
    networkLabel: 'HTTP 402 -> 200',
    status: 'allowed',
    latencyMs: Math.max(18, Date.now() - t2),
    summary: `Initial request returned HTTP 402 (${signal.priceDisplay}). ${sentinel.ensName} settled x402 exact proof and unlocked signed BTC risk score ${signal.riskScore}/100 (${signal.regime}).`,
    txOrProofId: signal.receiptHash,
    details: {
      httpInitial: 402,
      httpUnlocked: 200,
      price: signal.priceDisplay,
      riskScore: signal.riskScore,
      liquidationPressureBps: signal.liquidationPressureBps,
      receiptHash: signal.receiptHash,
    },
  });

  // Stage 3: Gemini AI + Quantitative DeFi Risk Reasoning
  const t3 = Date.now();
  const aiDecision = await runTreasuryReasoner({
    mode,
    market,
    signal,
    vault: tachiData.vault,
    hedera: hederaData.hedera,
    whitelistedTarget: cfg.tachi.whitelistedHedgeTarget,
    rogueTarget: cfg.tachi.rogueAttackTarget,
  });

  steps.push({
    id: 'ai_reason',
    stageNumber: 3,
    title: 'AI Risk & Allocation Synthesis',
    actorEns: executor.ensName,
    networkLabel: aiDecision.provider === 'gemini-live' ? `Gemini (${aiDecision.modelName})` : 'Quant Risk Engine',
    status: mode === 'compliant' ? 'allowed' : mode === 'human_escalation' ? 'escalated' : 'rejected',
    latencyMs: Math.max(24, Date.now() - t3),
    summary: aiDecision.summary,
    details: {
      provider: aiDecision.provider,
      confidencePct: aiDecision.confidencePct,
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

  steps.push({
    id: 'tachi_guard',
    stageNumber: 4,
    title: 'Tachi GuardedBTCVault Firewall',
    actorEns: executor.ensName,
    networkLabel: 'Tachi Signet EVM',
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

  // Stage 5 & 6: Hedera Smartest DeFi Agent Action + Immutable HCS Audit Log
  const t5 = Date.now();
  const hederaOutcome = await executeHederaDefiAndAudit({
    missionId,
    mode,
    verdict: tachiVerdict.verdict,
    amountHbar: aiDecision.proposedHederaHbar,
    agentEns: executor.ensName,
    hcs14Uaid: executor.hcs14Uaid,
    x402ReceiptHash: signal.receiptHash,
    aiSummary: aiDecision.summary,
    guardReason: tachiVerdict.reason,
    tachiTxHash: tachiVerdict.txHash,
  });
  const hederaLatency = Math.max(25, Date.now() - t5);

  steps.push({
    id: 'hedera_defi',
    stageNumber: 5,
    title: 'Hedera DeFi Liquidation Defense',
    actorEns: executor.ensName,
    networkLabel: 'Hedera Agent Kit (296)',
    status:
      tachiVerdict.verdict === 'ALLOWED'
        ? 'allowed'
        : tachiVerdict.verdict === 'ESCALATED'
        ? 'escalated'
        : 'rejected',
    latencyMs: Math.round(hederaLatency * 0.45),
    summary: hederaOutcome.defiSummary,
    txOrProofId: hederaOutcome.hederaTxId || cfg.hedera.guardContractAddress || 'AegisSpendCapPolicy',
    explorerUrl: hederaData.hedera.guardExplorerUrl,
    details: {
      executed: hederaOutcome.defiExecuted,
      proposedHbar: aiDecision.proposedHederaHbar,
      newHealthFactorPct: Number((hederaOutcome.newHealthFactorBps / 100).toFixed(1)),
      policyHook: 'AegisSpendCapPolicy + RejectToolPolicy',
    },
  });

  steps.push({
    id: 'hedera_hcs',
    stageNumber: 6,
    title: 'Hedera HCS Black-Box Audit',
    actorEns: executor.ensName,
    networkLabel: 'Hedera HCS (HashScan)',
    status: 'allowed',
    latencyMs: Math.round(hederaLatency * 0.55),
    summary: hederaOutcome.hcsRecord.liveOnHcs
      ? `Committed tamper-proof HCS-14 decision record #${hederaOutcome.hcsRecord.sequenceNumber} to Topic ${hederaOutcome.hcsRecord.topicId} on Hedera Testnet.`
      : `Prepared & signed HCS-14 audit entry #${hederaOutcome.hcsRecord.sequenceNumber} (verdict=${tachiVerdict.verdict}) ready for Topic ${hederaOutcome.hcsRecord.topicId}.`,
    txOrProofId: hederaOutcome.hcsRecord.hederaTxId || `seq#${hederaOutcome.hcsRecord.sequenceNumber}`,
    explorerUrl: hederaOutcome.hcsRecord.explorerUrl,
    details: {
      topicId: hederaOutcome.hcsRecord.topicId,
      sequenceNumber: hederaOutcome.hcsRecord.sequenceNumber,
      verdictLogged: tachiVerdict.verdict,
      liveOnHcs: hederaOutcome.hcsRecord.liveOnHcs,
    },
  });

  // Queue Human-in-the-Loop approval item when escalated (signed with HMAC for stateless Vercel cold-starts)
  let pendingApproval: PendingApproval | undefined;
  if (tachiVerdict.verdict === 'ESCALATED') {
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
    tachiVerdict.verdict === 'ALLOWED'
      ? `Cleared: ${aiDecision.proposedAmountSats.toLocaleString()} sats rebalanced on Tachi & +${aiDecision.proposedHederaHbar} HBAR hedged on Hedera`
      : tachiVerdict.verdict === 'ESCALATED'
      ? `Escalated: ${aiDecision.proposedAmountSats.toLocaleString()} sats paused at Human Approval Gate`
      : `Intercepted: Smart contract firewall rejected rogue payload (${tachiVerdict.errorName || 'PolicyViolation'})`;

  const mission: MissionRun = {
    missionId,
    startedAt,
    completedAt: new Date().toISOString(),
    mode,
    overallVerdict: tachiVerdict.verdict,
    headline,
    aiProvider: aiDecision.provider,
    aiRationale: aiDecision.summary,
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
  statelessSnapshot?: PendingApproval
): Promise<{ approval: PendingApproval; hcsRecord: MissionRun['hcsRecord'] }> {
  if (resolvedApprovalIds.has(approvalId)) {
    throw new Error(`Approval request ${approvalId} was already resolved.`);
  }

  let item = pendingApprovalsStore.find((p) => p.id === approvalId);
  if (!item && statelessSnapshot && statelessSnapshot.id === approvalId) {
    // Stateless Vercel Serverless recovery: cryptographically verify HMAC approvalToken before trusting snapshot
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
      throw new Error(
        `Co-sign execution blocked by GuardedBTCVault: ${execResult.reason}`
      );
    }

    item.resolvedAt = new Date().toISOString();
    resolvedApprovalIds.add(approvalId);
    item.status = 'approved';
    item.resolutionTxHash = execResult.txHash || item.actionHash;

    const hederaOutcome = await executeHederaDefiAndAudit({
      missionId: `human_${item.id}`,
      mode: 'human_escalation',
      verdict: 'ALLOWED',
      amountHbar: item.amountHbar,
      agentEns: item.agentEns,
      hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
      x402ReceiptHash: item.x402ReceiptHash,
      aiSummary: `Human operator co-signed ${item.amountSats.toLocaleString()} sat hedge & ${item.amountHbar} HBAR collateral top-up.`,
      guardReason: execResult.reason,
      tachiTxHash: execResult.txHash,
    });

    return { approval: item, hcsRecord: hederaOutcome.hcsRecord };
  }

  item.resolvedAt = new Date().toISOString();
  resolvedApprovalIds.add(approvalId);
  item.status = 'rejected';
  const hederaOutcome = await executeHederaDefiAndAudit({
    missionId: `human_${item.id}`,
    mode: 'human_escalation',
    verdict: 'REJECTED',
    amountHbar: 0,
    agentEns: item.agentEns,
    hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
    x402ReceiptHash: item.x402ReceiptHash,
    aiSummary: `Human operator explicitly rejected queued ${item.amountSats.toLocaleString()} sat hedge proposal.`,
    guardReason: 'Operator rejected high-value proposal in Human-in-the-Loop Queue.',
  });

  return { approval: item, hcsRecord: hederaOutcome.hcsRecord };
}

export function setVaultCircuitBreaker(paused: boolean): { paused: boolean } {
  return { paused: setLocalVaultPaused(paused) };
}

export function setAgentEacStatus(agentId: number, active: boolean) {
  return toggleAgentEacRole(agentId, active);
}

export function resetVaultDemoBudget() {
  return resetLocalDemoBudget();
}
