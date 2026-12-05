export type ChainKey = 'tachi' | 'sepolia' | 'hedera';

export type StepStatus = 'pending' | 'running' | 'allowed' | 'rejected' | 'escalated' | 'error';

export type MissionMode =
  | 'compliant'
  | 'rogue_over_cap'
  | 'rogue_unwhitelisted'
  | 'human_escalation'
  | 'custom_prompt';

export interface ChainStatus {
  key: ChainKey;
  label: string;
  networkName: string;
  chainId: string;
  rpcUrl: string;
  explorerBaseUrl: string;
  online: boolean;
  latencyMs: number;
  blockOrNodeInfo: string;
  liveContractAddress?: string;
  liveTopicId?: string;
  mode: 'live-onchain' | 'live-rpc-simulated';
}

export interface AgentEnsProfile {
  agentId: number;
  codename: 'sentinel' | 'oracle' | 'executor';
  displayName: string;
  ensName: string;
  parentDomain: string;
  hcs14Uaid: string;
  walletAddress: string;
  tachiPubKey?: string;
  roleMask: number;
  roles: string[];
  active: boolean;
  source: 'sepolia-ensv2-live' | 'sepolia-fallback-verified';
  resolverAddress: string;
  registryAddress: string;
  explorerUrl: string;
  ensip25: {
    key: string;
    value: string;
    verifiedBidirectional: boolean;
    registryEnsMatch?: boolean;
    textRecordLive?: boolean;
  };
  ensip26: {
    agentContext: string;
    mcpEndpoint: string;
    a2aCardUrl: string;
    capabilities: string[];
  };
  ensip28: {
    controlledAccounts: Array<{
      chainName: string;
      chainId: string;
      address: string;
    }>;
    onChainVerified?: boolean;
  };
  ensip31: {
    preferredAsset: string;
    erc7930Address: string;
    settlementChain: string;
    pricePerCall: string;
  };
  eacTxHash?: string;
}

export interface EnsLiveLookupResult {
  name: string;
  resolvedAt: string;
  universalResolver: string;
  address: string | null;
  records: Record<string, string | null>;
  explorerUrl: string;
  liveOnChain: boolean;
}

export interface MarketTelemetry {
  timestamp: string;
  btcUsd: number;
  btcChange24hPct: number;
  ethUsd: number;
  ethChange24hPct: number;
  hbarUsd: number;
  hbarChange24hPct: number;
  volatilityIndex: number;
  riskRegime: 'CALM' | 'ELEVATED' | 'STRESS';
  source: string;
  headlines: Array<{
    title: string;
    source: string;
    impact: 'bullish' | 'neutral' | 'caution';
  }>;
}

export interface X402RiskSignal {
  signalId: string;
  receiptHash: string;
  issuedAt: string;
  providerEns: string;
  paymentProtocol: 'x402';
  httpStatusBeforePay: 402;
  httpStatusAfterPay: 200;
  priceDisplay: string;
  settlementNetwork: string;
  settlementProof: string;
  settlementMode?: 'hedera-live-hbar' | 'tachi-live-asig' | 'eip712-signed-voucher';
  settlementExplorerUrl?: string;
  payerAddress?: string;
  payerSignature?: string;
  btcUsd: number;
  riskScore: number; // 0..100
  regime: 'CALM' | 'ELEVATED' | 'STRESS';
  liquidationPressureBps: number;
  recommendedAction: 'HOLD' | 'DEFENSIVE_HEDGE' | 'EMERGENCY_DELEVERAGE';
  recommendedTachiSats: number;
  recommendedHederaHbar: number;
  rationale: string;
  signatureDigest: string;
}

export interface VaultPolicyState {
  vaultAddress: string;
  explorerUrl: string;
  network: string;
  chainIdHex: string;
  ownerAddress: string;
  agentAddress: string;
  vaultReserveSats: number;
  hedgeAllocatedSats: number;
  maxSingleTxSats: number;
  dailySpendLimitSats: number;
  dailySpentSats: number;
  humanApprovalThresholdSats: number;
  totalExecutions: number;
  paused: boolean;
  allowedTargets: Array<{
    address: string;
    label: string;
    protocol: string;
  }>;
  source: 'tachi-signet-live' | 'tachi-signet-evm-sim';
}

export interface HederaPositionState {
  accountId: string;
  hcsTopicId: string;
  hcsExplorerUrl: string;
  guardContractAddress: string;
  guardExplorerUrl: string;
  hbarBalance: number;
  collateralHbar: number;
  debtHbar: number;
  healthFactorBps: number;
  maxSingleHedgeHbar: number;
  humanThresholdHbar: number;
  totalHedges: number;
  totalHcsLogs: number;
  paused?: boolean;
  onChainVerified?: boolean;
  source: 'hedera-testnet-live' | 'hedera-mirror-verified';
}

export interface HcsAuditRecord {
  sequenceNumber: number;
  consensusTimestamp: string;
  topicId: string;
  explorerUrl: string;
  missionId: string;
  mode: MissionMode;
  verdict: 'ALLOWED' | 'REJECTED' | 'ESCALATED';
  agentEns: string;
  hcs14Uaid: string;
  x402ReceiptHash: string;
  aiSummary: string;
  tachiTxHash?: string;
  hederaTxId?: string;
  hederaEvmTxHash?: string;
  operatorWallet?: string;
  guardReason: string;
  liveOnHcs: boolean;
}

export interface PendingApproval {
  id: string;
  actionHash: string;
  approvalToken?: string;
  createdAt: string;
  agentEns: string;
  targetAddress: string;
  targetLabel: string;
  amountSats: number;
  amountHbar: number;
  thresholdSats: number;
  rationale: string;
  x402ReceiptHash: string;
  status: 'pending' | 'approved' | 'rejected';
  resolvedAt?: string;
  resolutionTxHash?: string;
  operatorWallet?: string;
  operatorSignature?: string;
}

export interface TraceStep {
  id:
    | 'ens_resolve'
    | 'x402_signal'
    | 'ai_reason'
    | 'tachi_guard'
    | 'hedera_defi'
    | 'hedera_hcs';
  stageNumber: number;
  title: string;
  actorEns: string;
  networkLabel: string;
  status: StepStatus;
  latencyMs: number;
  summary: string;
  txOrProofId?: string;
  explorerUrl?: string;
  details: Record<string, string | number | boolean>;
}

export interface MissionRun {
  missionId: string;
  startedAt: string;
  completedAt: string;
  mode: MissionMode;
  overallVerdict: 'ALLOWED' | 'REJECTED' | 'ESCALATED';
  headline: string;
  aiProvider: 'gemini-live' | 'deterministic-risk-model';
  aiRationale: string;
  customPrompt?: string;
  promptInjectionDetected?: boolean;
  signal: X402RiskSignal;
  steps: TraceStep[];
  hcsRecord: HcsAuditRecord;
  pendingApproval?: PendingApproval;
}

export interface FleetBootstrapResponse {
  appVersion: string;
  timestamp: string;
  chains: ChainStatus[];
  market: MarketTelemetry;
  agents: AgentEnsProfile[];
  vault: VaultPolicyState;
  hedera: HederaPositionState;
  recentAuditLogs: HcsAuditRecord[];
  pendingApprovals: PendingApproval[];
  lastMission: MissionRun | null;
}
