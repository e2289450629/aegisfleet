import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { MissionMode, PendingApproval } from '../shared/types.js';
import { getDeploymentConfig } from '../shared/deployments.js';
import {
  getFleetBootstrap,
  runMultiAgentMission,
  resolvePendingApproval,
  setVaultCircuitBreaker,
  setAgentEacStatus,
  lookupEnsv2Live,
  resetVaultDemoBudget,
  type OperatorWalletAuth,
} from './lib/orchestrator.js';
import { fetchLiveMarketTelemetry } from './lib/market.js';
import { executeHederaX402MicroPayment } from './lib/hederaAgent.js';
import {
  buildX402Challenge,
  verifyX402PaymentHeaderAsync,
  computeRiskSignal,
  signAgentX402PaymentEip712,
} from './lib/x402Signal.js';
import { checkRateLimit, sanitizePublicError } from './lib/security.js';

export const app = new Hono();

const MAX_BODY_BYTES = 32_768;

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-PAYMENT', 'PAYMENT-SIGNATURE'],
    exposeHeaders: ['PAYMENT-REQUIRED', 'X-PAYMENT-RESPONSE', 'X-MCP-Endpoint', 'Retry-After'],
  })
);

// Security headers, body size guard, and per-IP sliding window rate limiter
app.use('*', async (c, next) => {
  const cfg = getDeploymentConfig();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-MCP-Endpoint', `${cfg.appBaseUrl}/api/mcp`);
  c.header(
    'Link',
    `<${cfg.appBaseUrl}/.well-known/agent.json>; rel="describedby", <${cfg.appBaseUrl}/.well-known/x402>; rel="payment"`
  );

  if (c.req.path.startsWith('/api/')) {
    c.header('Cache-Control', 'no-store');
  }

  const contentLength = Number(c.req.header('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return c.json({ error: 'Request payload exceeds 32 KB limit.' }, 413);
  }

  const isTestEnv = process.env.VITEST === 'true' && !c.req.header('x-test-ratelimit');
  if (!isTestEnv && c.req.path.startsWith('/api/') && c.req.path !== '/api/health') {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'local';
    const isWrite = c.req.method === 'POST';
    const limit = isWrite ? 24 : 90;
    const rl = checkRateLimit(`${ip}:${isWrite ? 'w' : 'r'}`, limit, 60_000);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSeconds));
      return c.json(
        { error: 'Rate limit exceeded. Please wait briefly before sending additional requests.' },
        429
      );
    }
  }

  await next();
});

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
    return c.json({ error: sanitizePublicError(err, 'Failed to load fleet telemetry') }, 500);
  }
});

// Live zero-cache Sepolia ENSv2 UniversalResolver V2 lookup for judges & auditors
app.get('/api/ens/lookup', async (c) => {
  try {
    const name = c.req.query('name') || 'sentinel.aegisfleet.eth';
    const result = await lookupEnsv2Live(name);
    return c.json(result);
  } catch (err) {
    return c.json({ error: sanitizePublicError(err, 'ENSv2 lookup failed') }, 400);
  }
});

// Execute end-to-end 6-stage Glass-Box multi-agent mission (including custom natural-language / prompt-injection sandbox!)
app.post('/api/mission/run', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: MissionMode;
      customPrompt?: string;
    };
    const allowedModes: MissionMode[] = [
      'compliant',
      'rogue_over_cap',
      'rogue_unwhitelisted',
      'human_escalation',
      'custom_prompt',
    ];
    const customPrompt =
      typeof body.customPrompt === 'string' ? body.customPrompt.trim().slice(0, 420) : undefined;
    const mode: MissionMode = allowedModes.includes(body.mode as MissionMode)
      ? (body.mode as MissionMode)
      : customPrompt
      ? 'custom_prompt'
      : 'compliant';
    const result = await runMultiAgentMission(mode, { customPrompt });
    const snapshot = await getFleetBootstrap();
    return c.json({ mission: result, bootstrap: snapshot });
  } catch (err) {
    return c.json({ error: sanitizePublicError(err, 'Mission execution failed') }, 500);
  }
});

// Operator Human-in-the-Loop approval resolution (supports stateless Vercel cold starts + optional EIP-712 wallet signature!)
app.post('/api/approvals/:id/resolve', async (c) => {
  try {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as {
      decision?: 'approve' | 'reject';
      approval?: PendingApproval;
      operatorAuth?: OperatorWalletAuth;
    };
    if (body.decision !== 'approve' && body.decision !== 'reject') {
      return c.json({ error: 'decision must be "approve" or "reject"' }, 400);
    }
    const resolution = await resolvePendingApproval(
      id,
      body.decision,
      body.approval,
      body.operatorAuth
    );
    const snapshot = await getFleetBootstrap();
    return c.json({ resolution, bootstrap: snapshot });
  } catch (err) {
    return c.json({ error: sanitizePublicError(err, 'Approval resolution failed') }, 400);
  }
});

// Emergency Vault Circuit Breaker toggle (synced on-chain to HederaDeFiGuard.sol)
app.post('/api/policy/pause', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { paused?: boolean };
    const result = await setVaultCircuitBreaker(Boolean(body.paused));
    const snapshot = await getFleetBootstrap();
    return c.json({ ...result, bootstrap: snapshot });
  } catch (err) {
    return c.json({ error: sanitizePublicError(err, 'Failed to toggle circuit breaker') }, 500);
  }
});

// Reset simulated 24h demo budget window (local simulation helper)
app.post('/api/policy/reset-budget', async (c) => {
  const result = resetVaultDemoBudget();
  const snapshot = await getFleetBootstrap();
  return c.json({ ...result, bootstrap: snapshot });
});

// ENSv2 Enhanced Access Control (EAC) agent pruning/restoring toggle (executes live Sepolia updateAgentRole tx!)
app.post('/api/ens/eac/toggle', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { agentId?: number; active?: boolean };
    const agentId = Number(body.agentId ?? 3);
    if (![1, 2, 3].includes(agentId)) {
      return c.json({ error: 'agentId must be 1, 2, or 3' }, 400);
    }
    const updated = await setAgentEacStatus(agentId, Boolean(body.active));
    const snapshot = await getFleetBootstrap();
    return c.json({ updated, bootstrap: snapshot });
  } catch (err) {
    return c.json({ error: sanitizePublicError(err, 'Failed to update EAC permission') }, 500);
  }
});

// Genuine HTTP 402 Payment Required x402 Paid BTC Risk Signal Endpoint (EIP-712 + HMAC + Anti-Replay)
app.get('/api/x402/btc-risk-signal', async (c) => {
  const cfg = getDeploymentConfig();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const paymentHeader = c.req.header('X-PAYMENT') || c.req.header('PAYMENT-SIGNATURE') || '';

  const check = await verifyX402PaymentHeaderAsync(paymentHeader, { consumeNonce: true });
  if (!check.valid || !check.payload) {
    const challenge = buildX402Challenge(resourceUrl);
    if (paymentHeader) {
      challenge.error = check.reason || challenge.error;
    }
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
        settlementProof: check.payload.txHashOrVoucher,
        receiptHash: signal.receiptHash,
      }),
      'utf8'
    ).toString('base64')
  );
  return c.json(signal, 200);
});

// Live 402 -> Hedera 0.01 HBAR Micro-Payment + EIP-712 Sign -> 200 Roundtrip Probe
app.post('/api/x402/test-roundtrip', async (c) => {
  const cfg = getDeploymentConfig();
  const resourceUrl = `${cfg.appBaseUrl}/api/x402/btc-risk-signal`;
  const challenge = buildX402Challenge(resourceUrl);

  const microPay = await executeHederaX402MicroPayment({
    payerEns: `sentinel.${cfg.sepolia.parentDomain}`,
    memoTag: `probe_${Date.now().toString(36)}`,
    amountHbar: 0.01,
  });

  const signedHeader = await signAgentX402PaymentEip712({
    payerEns: `sentinel.${cfg.sepolia.parentDomain}`,
    network: challenge.accepts[0].network,
    amount: challenge.accepts[0].maxAmountRequired,
    txHashOrVoucher: microPay.txId,
    settlementMode: microPay.settledOnChain ? 'hedera-live-hbar' : 'eip712-signed-voucher',
    settlementExplorerUrl: microPay.explorerUrl,
  });

  const verified = await verifyX402PaymentHeaderAsync(signedHeader, { consumeNonce: true });
  if (!verified.valid || !verified.payload) {
    return c.json({ error: verified.reason || 'x402 self-check failed' }, 500);
  }
  const market = await fetchLiveMarketTelemetry();
  const signal = computeRiskSignal(market, verified.payload, 'compliant');
  return c.json({
    step1_challengeStatus: 402,
    step1_challenge: challenge,
    step2_paymentHeaderPreview: `${signedHeader.slice(0, 44)}...`,
    step2_settlementTxId: microPay.txId || null,
    step2_explorerUrl: microPay.explorerUrl || null,
    step3_unlockedStatus: 200,
    step3_signal: signal,
  });
});

const MCP_TOOLS = [
  {
    name: 'get_fleet_status',
    description:
      'Inspect live ENSv2 agent identities (ENSIP-25/26/28/31 + EAC), Tachi GuardedBTCVault limits, live spot telemetry, and Hedera HCS audit logs.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'buy_btc_risk_signal_x402',
    description:
      'Execute an HTTP 402 Payment Required handshake with oracle.aegisfleet.eth to unlock a signed quantitative BTC & DeFi risk signal.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'run_guarded_rebalance',
    description:
      'Execute a policy-guarded treasury mission across Sepolia ENSv2, x402, Tachi GuardedBTCVault, and Hedera Consensus Service (supports customPrompt stress testing).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['compliant', 'rogue_over_cap', 'rogue_unwhitelisted', 'human_escalation', 'custom_prompt'],
        },
        customPrompt: {
          type: 'string',
          description: 'Optional natural-language operator directive or adversarial prompt-injection test string.',
        },
      },
    },
  },
] as const;

// Live MCP JSON-RPC 2.0 Endpoint (referenced directly by ENSv2 ENSIP-26 records!)
app.get('/api/mcp', (c) => {
  const cfg = getDeploymentConfig();
  return c.json({
    protocol: 'model-context-protocol',
    protocolVersion: '2025-03-26',
    server: 'aegisfleet-mcp',
    ensParent: cfg.sepolia.parentDomain,
    transport: 'streamable-http-jsonrpc',
    tools: MCP_TOOLS,
  });
});

app.post('/api/mcp', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: { name?: string; arguments?: { mode?: MissionMode; customPrompt?: string } };
  };
  const id = req.id ?? 1;

  if (req.method === 'initialize') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'aegisfleet-mcp', version: '1.1.0' },
      },
    });
  }

  if (req.method === 'tools/list') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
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
    if (toolName === 'buy_btc_risk_signal_x402') {
      const cfg = getDeploymentConfig();
      const challenge = buildX402Challenge(`${cfg.appBaseUrl}/api/x402/btc-risk-signal`);
      const header = await signAgentX402PaymentEip712({
        payerEns: `sentinel.${cfg.sepolia.parentDomain}`,
        network: challenge.accepts[0].network,
        amount: challenge.accepts[0].maxAmountRequired,
      });
      const verified = await verifyX402PaymentHeaderAsync(header, { consumeNonce: true });
      const market = await fetchLiveMarketTelemetry();
      const signal = computeRiskSignal(market, verified.payload!, 'compliant');
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(signal) }] },
      });
    }
    if (toolName === 'run_guarded_rebalance') {
      const customPrompt = req.params?.arguments?.customPrompt;
      const mode = req.params?.arguments?.mode || (customPrompt ? 'custom_prompt' : 'compliant');
      const run = await runMultiAgentMission(mode, { customPrompt });
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(run) }] },
      });
    }
    return c.json(
      {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown MCP tool: ${String(toolName)}` },
      },
      400
    );
  }

  return c.json(
    {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Unsupported MCP method: ${String(req.method || '(missing)')}`,
      },
    },
    400
  );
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
          price: `0.01 HBAR / ${process.env.X402_PRICE_SATS || '100'} sats ($${process.env.X402_PRICE_USDC || '0.005'} USDC)`,
          networks: ['hedera-testnet:296', 'tachi-signet-evm:0x54434849'],
          description: 'Signed quantitative BTC volatility and liquidation-risk telemetry report.',
        },
      ],
    };
  }
  if (kind === 'openapi') {
    return {
      openapi: '3.1.0',
      info: {
        title: 'AegisFleet Control Plane & x402 Risk Signal API',
        version: '1.1.0',
        description:
          'Policy-guarded autonomous multi-agent BTC & DeFi treasury across Tachi Bitcoin Signet EVM, Sepolia ENSv2, and Hedera Testnet.',
      },
      servers: [{ url: cfg.appBaseUrl }],
      paths: {
        '/api/bootstrap': { get: { summary: 'Live multi-chain fleet telemetry' } },
        '/api/ens/lookup': { get: { summary: 'Live zero-cache Sepolia ENSv2 UniversalResolver V2 lookup' } },
        '/api/mission/run': {
          post: { summary: 'Execute compliant, adversarial, human-gated, or custom natural-language mission' },
        },
        '/api/x402/btc-risk-signal': { get: { summary: 'x402 paid BTC risk signal endpoint (HTTP 402 -> 200)' } },
        '/api/mcp': { post: { summary: 'Model Context Protocol (JSON-RPC 2.0) server' } },
      },
    };
  }
  return {
    name: 'AegisFleet Autonomous Guarded Treasury',
    description:
      'Multi-agent risk-guarded BTC and DeFi treasury unifying Tachi Bitcoin Signet EVM policy vaults, Ethereum Sepolia ENSv2 identities (ENSIP-25/26/28/31 + EAC), x402 paid risk signals, and Hedera Consensus Service audit logs.',
    url: cfg.appBaseUrl,
    documentationUrl: `${cfg.appBaseUrl}/llms.txt`,
    ensParent: cfg.sepolia.parentDomain,
    version: '1.1.0',
    provider: { organization: 'AegisFleet', url: cfg.appBaseUrl },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      mcp: `${cfg.appBaseUrl}/api/mcp`,
      x402: `${cfg.appBaseUrl}/api/x402/btc-risk-signal`,
    },
    skills: [
      {
        id: 'btc-risk-signal-x402',
        name: 'Paid BTC & DeFi Risk Telemetry (x402)',
        description:
          'Returns signed BTC volatility score, liquidation pressure, and defensive hedge sizing over HTTP 402 settled via Hedera 0.01 HBAR & EIP-712.',
        tags: ['bitcoin', 'x402', 'defi-risk', 'tachi', 'hedera'],
      },
      {
        id: 'guarded-btc-rebalance',
        name: 'Policy-Guarded Treasury Execution',
        description:
          'Validates single-tx caps, destination allowlists, and human approval thresholds inside GuardedBTCVault.sol and HederaDeFiGuard.sol.',
        tags: ['guardrails', 'tachi-signet', 'hedera-agent-kit'],
      },
      {
        id: 'ensv2-hcs-audit',
        name: 'ENSv2 Identity & Hedera HCS Audit Trail',
        description:
          'Resolves live ENSIP-25/26/28/31 agent profiles and commits tamper-proof HCS-14 decision logs to HashScan.',
        tags: ['ensv2', 'hedera-hcs', 'hcs-14', 'audit'],
      },
    ],
    agents: [
      {
        name: `sentinel.${cfg.sepolia.parentDomain}`,
        role: 'Risk Monitor & x402 Buyer',
        hcs14: 'uaid:aid:hedera-testnet:aegisfleet-sentinel-01',
      },
      {
        name: `oracle.${cfg.sepolia.parentDomain}`,
        role: 'Paid x402 BTC Signal Provider',
        hcs14: 'uaid:aid:hedera-testnet:aegisfleet-oracle-02',
      },
      {
        name: `executor.${cfg.sepolia.parentDomain}`,
        role: 'Policy-Guarded Tachi & Hedera Executor',
        hcs14: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
      },
    ],
  };
}

app.get('/.well-known/agent.json', (c) => c.json(buildWellKnownPayload('agent')));
app.get('/.well-known/agents.json', (c) => c.json(buildWellKnownPayload('agent')));
app.get('/.well-known/x402', (c) => c.json(buildWellKnownPayload('x402')));
app.get('/openapi.json', (c) => c.json(buildWellKnownPayload('openapi')));
app.get('/api/well-known', (c) => c.json(buildWellKnownPayload(c.req.query('kind') || 'agent')));
