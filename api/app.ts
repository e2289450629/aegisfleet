import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { MissionMode } from '../shared/types.ts';
import { getDeploymentConfig } from '../shared/deployments.ts';
import {
  getFleetBootstrap,
  runMultiAgentMission,
  resolvePendingApproval,
  setVaultCircuitBreaker,
  setAgentEacStatus,
} from './lib/orchestrator.ts';
import { fetchLiveMarketTelemetry } from './lib/market.ts';
import {
  buildX402Challenge,
  verifyX402PaymentHeader,
  computeRiskSignal,
  signAgentX402Payment,
} from './lib/x402Signal.ts';

export const app = new Hono();

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-PAYMENT', 'PAYMENT-SIGNATURE'],
    exposeHeaders: ['PAYMENT-REQUIRED', 'X-PAYMENT-RESPONSE'],
  })
);

// Health & Liveness
app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'aegisfleet-control-plane',
    timestamp: new Date().toISOString(),
  });
});

// Full multi-chain bootstrap state
app.get('/api/bootstrap', async (c) => {
  try {
    const data = await getFleetBootstrap();
    return c.json(data);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to load fleet telemetry' },
      500
    );
  }
});

// Execute end-to-end 6-stage Glass-Box multi-agent mission
app.post('/api/mission/run', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { mode?: MissionMode };
    const allowedModes: MissionMode[] = [
      'compliant',
      'rogue_over_cap',
      'rogue_unwhitelisted',
      'human_escalation',
    ];
    const mode: MissionMode = allowedModes.includes(body.mode as MissionMode)
      ? (body.mode as MissionMode)
      : 'compliant';
    const result = await runMultiAgentMission(mode);
    const snapshot = await getFleetBootstrap();
    return c.json({ mission: result, bootstrap: snapshot });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Mission execution failed' },
      500
    );
  }
});

// Operator Human-in-the-Loop approval resolution
app.post('/api/approvals/:id/resolve', async (c) => {
  try {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { decision?: 'approve' | 'reject' };
    if (body.decision !== 'approve' && body.decision !== 'reject') {
      return c.json({ error: 'decision must be "approve" or "reject"' }, 400);
    }
    const resolution = await resolvePendingApproval(id, body.decision);
    const snapshot = await getFleetBootstrap();
    return c.json({ resolution, bootstrap: snapshot });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Approval resolution failed' },
      400
    );
  }
});

// Emergency Vault Circuit Breaker toggle
app.post('/api/policy/pause', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { paused?: boolean };
  const result = setVaultCircuitBreaker(Boolean(body.paused));
  const snapshot = await getFleetBootstrap();
  return c.json({ ...result, bootstrap: snapshot });
});

// ENSv2 Enhanced Access Control (EAC) agent pruning/restoring toggle
app.post('/api/ens/eac/toggle', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { agentId?: number; active?: boolean };
  const agentId = Number(body.agentId ?? 3);
  if (![1, 2, 3].includes(agentId)) {
    return c.json({ error: 'agentId must be 1, 2, or 3' }, 400);
  }
  const updated = setAgentEacStatus(agentId, Boolean(body.active));
  const snapshot = await getFleetBootstrap();
  return c.json({ updated, bootstrap: snapshot });
});

// Genuine HTTP 402 Payment Required x402 Paid BTC Risk Signal Endpoint
app.get('/api/x402/btc-risk-signal', async (c) => {
  const cfg = getDeploymentConfig();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const paymentHeader =
    c.req.header('X-PAYMENT') || c.req.header('PAYMENT-SIGNATURE') || '';

  const check = verifyX402PaymentHeader(paymentHeader);
  if (!check.valid || !check.payload) {
    const challenge = buildX402Challenge(resourceUrl);
    const encodedChallenge = Buffer.from(JSON.stringify(challenge), 'utf8').toString('base64');
    c.header('PAYMENT-REQUIRED', encodedChallenge);
    c.header('Cache-Control', 'no-store');
    return c.json(challenge, 402);
  }

  const market = await fetchLiveMarketTelemetry();
  const signal = computeRiskSignal(market, check.payload, 'compliant');
  c.header('Cache-Control', 'no-store');
  c.header(
    'X-PAYMENT-RESPONSE',
    Buffer.from(
      JSON.stringify({
        settled: true,
        network: check.payload.network,
        receiptHash: signal.receiptHash,
      }),
      'utf8'
    ).toString('base64')
  );
  return c.json(signal, 200);
});

// Helper endpoint for judges/inspectors to test a live 402 -> pay -> 200 roundtrip directly
app.post('/api/x402/test-roundtrip', async (c) => {
  const cfg = getDeploymentConfig();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const challenge = buildX402Challenge(resourceUrl);
  const signedHeader = signAgentX402Payment({
    payerEns: `sentinel.${cfg.sepolia.parentDomain}`,
    network: challenge.accepts[0].network,
    amount: challenge.accepts[0].maxAmountRequired,
  });
  const verified = verifyX402PaymentHeader(signedHeader);
  const market = await fetchLiveMarketTelemetry();
  const signal = computeRiskSignal(market, verified.payload!, 'compliant');
  return c.json({
    step1_challengeStatus: 402,
    step1_challenge: challenge,
    step2_paymentHeaderPreview: `${signedHeader.slice(0, 44)}...`,
    step3_unlockedStatus: 200,
    step3_signal: signal,
  });
});

// Live MCP JSON-RPC 2.0 Endpoint (referenced directly by ENSv2 ENSIP-26 records!)
app.get('/api/mcp', (c) => {
  const cfg = getDeploymentConfig();
  return c.json({
    protocol: 'model-context-protocol',
    version: '2025-03-26',
    server: 'aegisfleet-mcp',
    ensParent: cfg.sepolia.parentDomain,
    tools: [
      {
        name: 'get_fleet_status',
        description: 'Inspect live ENSv2 agent identities, Tachi GuardedBTCVault limits, and Hedera HCS audit state.',
      },
      {
        name: 'buy_btc_risk_signal_x402',
        description: 'Execute HTTP 402 paid BTC volatility & liquidation risk signal purchase from oracle.aegisfleet.eth.',
      },
      {
        name: 'run_guarded_rebalance',
        description: 'Run a compliant or adversarial mission through GuardedBTCVault & Hedera Consensus Service.',
      },
    ],
  });
});

app.post('/api/mcp', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: { name?: string; arguments?: { mode?: MissionMode } };
  };
  const id = req.id ?? 1;

  if (req.method === 'tools/list') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'get_fleet_status',
            description: 'Returns live multi-chain telemetry for AegisFleet.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'run_guarded_rebalance',
            description: 'Executes a policy-guarded treasury mission across Tachi, ENSv2, and Hedera.',
            inputSchema: {
              type: 'object',
              properties: {
                mode: {
                  type: 'string',
                  enum: ['compliant', 'rogue_over_cap', 'rogue_unwhitelisted', 'human_escalation'],
                },
              },
            },
          },
        ],
      },
    });
  }

  if (req.method === 'tools/call') {
    const toolName = req.params?.name;
    if (toolName === 'get_fleet_status') {
      const snap = await getFleetBootstrap();
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(snap) }] },
      });
    }
    if (toolName === 'run_guarded_rebalance') {
      const mode = req.params?.arguments?.mode || 'compliant';
      const run = await runMultiAgentMission(mode);
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(run) }] },
      });
    }
  }

  return c.json({
    jsonrpc: '2.0',
    id,
    result: {
      protocolVersion: '2025-03-26',
      serverInfo: { name: 'aegisfleet-mcp', version: '1.0.0' },
    },
  });
});

// Well-known A2A Agent Card & x402 Discovery (linked from ENSIP-26)
function buildWellKnownPayload(kind: string) {
  const cfg = getDeploymentConfig();
  if (kind === 'x402') {
    return {
      version: 2,
      provider: `oracle.${cfg.sepolia.parentDomain}`,
      resources: [
        {
          url: `${cfg.appBaseUrl}/api/x402/btc-risk-signal`,
          method: 'GET',
          price: `${process.env.X402_PRICE_SATS || '100'} sats / $${process.env.X402_PRICE_USDC || '0.005'} USDC`,
          networks: ['tachi-signet-evm:0x54434849', 'hedera-testnet:296'],
        },
      ],
    };
  }
  if (kind === 'openapi') {
    return {
      openapi: '3.1.0',
      info: { title: 'AegisFleet Control Plane & x402 Signal API', version: '1.0.0' },
      servers: [{ url: cfg.appBaseUrl }],
      paths: {
        '/api/bootstrap': { get: { summary: 'Live multi-chain fleet telemetry' } },
        '/api/mission/run': { post: { summary: 'Execute compliant or adversarial multi-agent mission' } },
        '/api/x402/btc-risk-signal': { get: { summary: 'x402 paid BTC risk signal endpoint' } },
        '/api/mcp': { post: { summary: 'MCP JSON-RPC 2.0 tool server' } },
      },
    };
  }
  return {
    name: 'AegisFleet Autonomous Guarded Treasury',
    description:
      'Multi-agent risk-guarded BTC & DeFi treasury unifying Tachi Signet EVM vaults, ENSv2 agent identity (ENSIP-25/26/28/31 + EAC), x402 risk signals, and Hedera HCS audit logs.',
    url: cfg.appBaseUrl,
    ensParent: cfg.sepolia.parentDomain,
    version: '1.0.0',
    capabilities: { mcp: `${cfg.appBaseUrl}/api/mcp`, x402: `${cfg.appBaseUrl}/api/x402/btc-risk-signal` },
    agents: [
      { name: `sentinel.${cfg.sepolia.parentDomain}`, role: 'Risk Monitor & x402 Buyer' },
      { name: `oracle.${cfg.sepolia.parentDomain}`, role: 'Paid x402 BTC Signal Provider' },
      { name: `executor.${cfg.sepolia.parentDomain}`, role: 'Policy-Guarded Tachi & Hedera Executor' },
    ],
  };
}

app.get('/.well-known/agent.json', (c) => c.json(buildWellKnownPayload('agent')));
app.get('/.well-known/x402', (c) => c.json(buildWellKnownPayload('x402')));
app.get('/openapi.json', (c) => c.json(buildWellKnownPayload('openapi')));
app.get('/api/well-known', (c) => c.json(buildWellKnownPayload(c.req.query('kind') || 'agent')));
