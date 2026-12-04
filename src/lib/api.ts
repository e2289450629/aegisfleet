import type {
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

export function runMission(mode: MissionMode): Promise<{
  mission: MissionRun;
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/mission/run', {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
}

export function resolveApproval(
  id: string,
  decision: 'approve' | 'reject',
  approval?: PendingApproval
): Promise<{
  resolution: { approval: PendingApproval; hcsRecord: HcsAuditRecord };
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ decision, approval }),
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
  updated: { agentId: number; active: boolean; roleMask: number };
  bootstrap: FleetBootstrapResponse;
}> {
  return fetchJson('/api/ens/eac/toggle', {
    method: 'POST',
    body: JSON.stringify({ agentId, active }),
  });
}

export function testX402Roundtrip(): Promise<{
  step1_challengeStatus: number;
  step1_challenge: unknown;
  step2_paymentHeaderPreview: string;
  step3_unlockedStatus: number;
  step3_signal: unknown;
}> {
  return fetchJson('/api/x402/test-roundtrip', { method: 'POST' });
}
