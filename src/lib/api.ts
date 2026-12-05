import type {
  EnsLiveLookupResult,
  FleetBootstrapResponse,
  MissionMode,
  MissionRun,
  PendingApproval,
  HcsAuditRecord,
} from '../../shared/types';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchBootstrap(): Promise<FleetBootstrapResponse> {
  return fetchJson<FleetBootstrapResponse>('/api/bootstrap');
}

export function runMission(
  mode: MissionMode,
  customPrompt?: string
): Promise<{
  mission: MissionRun;
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/mission/run', {
    method: 'POST',
    body: JSON.stringify({ mode, customPrompt }),
  });
}

export function resolveApproval(
  id: string,
  decision: 'approve' | 'reject',
  approval?: PendingApproval,
  operatorAuth?: {
    walletAddress: `0x${string}`;
    signature: `0x${string}`;
    chainId: number;
  }
): Promise<{
  resolution: { approval: PendingApproval; hcsRecord: HcsAuditRecord };
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ decision, approval, operatorAuth }),
  });
}

export function resetDemoBudget(): Promise<{
  dailySpentSats: number;
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/policy/reset-budget', { method: 'POST' });
}

export function toggleCircuitBreaker(paused: boolean): Promise<{
  paused: boolean;
  txHash?: string;
  explorerUrl?: string;
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/policy/pause', {
    method: 'POST',
    body: JSON.stringify({ paused }),
  });
}

export function toggleAgentEac(
  agentId: number,
  active: boolean
): Promise<{
  updated: {
    agentId: number;
    active: boolean;
    roleMask: number;
    txHash?: string;
    explorerUrl?: string;
    liveOnChain?: boolean;
  };
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/ens/eac/toggle', {
    method: 'POST',
    body: JSON.stringify({ agentId, active }),
  });
}

export function lookupEnsLive(name: string): Promise<EnsLiveLookupResult> {
  return fetchJson<EnsLiveLookupResult>(`/api/ens/lookup?name=${encodeURIComponent(name)}`);
}

export function testX402Roundtrip(): Promise<{
  step1_challengeStatus: number;
  step1_challenge: unknown;
  step2_paymentHeaderPreview: string;
  step2_settlementTxId?: string | null;
  step2_explorerUrl?: string | null;
  step3_unlockedStatus: number;
  step3_signal: unknown;
}> {
  return fetchJson('/api/x402/test-roundtrip', { method: 'POST' });
}
