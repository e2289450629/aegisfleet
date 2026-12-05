import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import {
  buildDeployTx,
  buildCallTx,
  signEVMTx,
  evmTxHash,
  evmAddressFromPubKey,
  maxGasFeeSats,
  MIN_GAS_PRICE,
  MAX_GAS_PER_EVM_CALL,
} from '@tachibtc/tachi-sdk-ts';
import { encodeFunctionData, keccak256, toHex } from 'viem';
import { COMPILED_CONTRACTS } from '../shared/generated/contracts.js';
import {
  DEFAULT_WHITELISTED_HEDGE_TARGET,
  DEFAULT_ROGUE_UNWHITELISTED_TARGET,
} from '../shared/deployments.js';
import {
  buildX402Challenge,
  signAgentX402Payment,
  verifyX402PaymentHeader,
} from '../api/lib/x402Signal.js';
import {
  executeOrSimulateTachiGuard,
  setLocalVaultPaused,
  computeGuardedActionHash,
  resetLocalDemoBudget,
} from '../api/lib/tachiVault.js';
import { AegisSpendCapPolicy, normalizeHederaTimestamp } from '../api/lib/hederaAgent.js';
import {
  signApprovalToken,
  verifyApprovalToken,
  sanitizePublicError,
  resetRateLimitsForTests,
} from '../api/lib/security.js';
import { app } from '../api/app.js';

describe('AegisFleet Smart Contracts & Tachi Signet EVM Constraints', () => {
  it('compiles all 4 hardened contracts cleanly under Tachi 1,000,000 gas ceiling', () => {
    expect(COMPILED_CONTRACTS.GuardedBTCVault.bytecode.startsWith('0x')).toBe(true);
    expect(COMPILED_CONTRACTS.GuardedBTCVault.estimatedDeployGas).toBeLessThan(
      Number(MAX_GAS_PER_EVM_CALL)
    );
    expect(COMPILED_CONTRACTS.TachiSignalToken.estimatedDeployGas).toBeLessThan(
      Number(MAX_GAS_PER_EVM_CALL)
    );
    const abiNames = COMPILED_CONTRACTS.GuardedBTCVault.abi.map((x: { name?: string }) => x.name);
    expect(abiNames).toContain('SignalReceiptAlreadyUsed');
    expect(abiNames).toContain('InvalidPolicyBounds');
    const hederaAbiNames = COMPILED_CONTRACTS.HederaDeFiGuard.abi.map((x: { name?: string }) => x.name);
    expect(hederaAbiNames).toContain('ProofAlreadyConsumed');
    expect(hederaAbiNames).toContain('InvalidBounds');
    expect(COMPILED_CONTRACTS.ERC8004AgentRegistry.deployedBytecodeSize).toBeGreaterThan(500);
    expect(COMPILED_CONTRACTS.HederaDeFiGuard.deployedBytecodeSize).toBeGreaterThan(500);
  });

  it('builds and BIP-340 Schnorr-signs valid Tachi EVM deploy and call transactions', async () => {
    const priv = randomBytes(32);
    const pub = schnorr.getPublicKey(priv);
    const evmAddr = evmAddressFromPubKey(pub);
    expect(evmAddr).toMatch(/^0x[0-9a-f]{40}$/);

    const fakeVtxoId = randomBytes(32);
    const gasLimit = 860_000n;
    const fee = maxGasFeeSats({ gasLimit, gasPrice: MIN_GAS_PRICE });
    expect(fee).toBe(860n);

    const deployTx = buildDeployTx({
      inputs: [fakeVtxoId],
      outputs: [{ owner: pub, amount: 5000n }],
      pubKey: pub,
      nonce: 0n,
      gasLimit,
      gasPrice: MIN_GAS_PRICE,
      initCode: COMPILED_CONTRACTS.TachiSignalToken.bytecode,
    });
    const signedDeploy = await signEVMTx(deployTx, (d) => schnorr.sign(d, priv));
    const txHash = await evmTxHash(signedDeploy);
    expect(txHash.length).toBeGreaterThanOrEqual(64);

    const calldata = encodeFunctionData({
      abi: COMPILED_CONTRACTS.GuardedBTCVault.abi,
      functionName: 'executeGuardedRebalance',
      args: [
        DEFAULT_WHITELISTED_HEDGE_TARGET,
        20_000n,
        keccak256(toHex('proof-1')),
        'unit-test',
      ],
    });
    const callTx = buildCallTx({
      inputs: [fakeVtxoId],
      outputs: [{ owner: pub, amount: 4000n }],
      pubKey: pub,
      nonce: 1n,
      gasLimit: 250_000n,
      gasPrice: MIN_GAS_PRICE,
      to: DEFAULT_WHITELISTED_HEDGE_TARGET,
      data: calldata,
    });
    const signedCall = await signEVMTx(callTx, (d) => schnorr.sign(d, priv));
    expect(signedCall.signature?.length).toBe(64);
  });
});

describe('x402 Paid Risk Signal Gate & Anti-Replay Hardening', () => {
  it('enforces HTTP 402 unpaid, unlocks HTTP 200 once, and blocks replay & expired envelopes', async () => {
    const unpaidRes = await app.request('http://localhost/api/x402/btc-risk-signal');
    expect(unpaidRes.status).toBe(402);
    expect(unpaidRes.headers.get('PAYMENT-REQUIRED')).toBeTruthy();

    // Tampered header rejected
    const badRes = await app.request('http://localhost/api/x402/btc-risk-signal', {
      headers: { 'X-PAYMENT': Buffer.from('{"bad":true}').toString('base64') },
    });
    expect(badRes.status).toBe(402);

    // Expired payment envelope (> 5m old) rejected
    const challenge = buildX402Challenge('http://localhost/api/x402/btc-risk-signal');
    const expiredHeader = signAgentX402Payment({
      payerEns: 'sentinel.aegisfleet.eth',
      network: challenge.accepts[0].network,
      amount: challenge.accepts[0].maxAmountRequired,
      issuedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });
    expect(verifyX402PaymentHeader(expiredHeader).valid).toBe(false);

    // Valid signed x402 proof returns 200 on first redemption
    const validHeader = signAgentX402Payment({
      payerEns: 'sentinel.aegisfleet.eth',
      network: challenge.accepts[0].network,
      amount: challenge.accepts[0].maxAmountRequired,
    });
    const paidRes = await app.request('http://localhost/api/x402/btc-risk-signal', {
      headers: { 'X-PAYMENT': validHeader },
    });
    expect(paidRes.status).toBe(200);
    expect(paidRes.headers.get('X-PAYMENT-RESPONSE')).toBeTruthy();

    // Replaying the EXACT same X-PAYMENT header is immediately rejected with 402!
    const replayRes = await app.request('http://localhost/api/x402/btc-risk-signal', {
      headers: { 'X-PAYMENT': validHeader },
    });
    expect(replayRes.status).toBe(402);
    const replayBody = (await replayRes.json()) as { error: string };
    expect(replayBody.error.toLowerCase()).toContain('replay');
  });
});

describe('Deterministic GuardedBTCVault & Hedera Agent Kit Policy Enforcement', () => {
  it('allows compliant rebalance, blocks x402 receipt replay, rejects rogue/over-cap, escalates medium-high, and respects pause', async () => {
    setLocalVaultPaused(false);
    resetLocalDemoBudget();
    const proof1 = keccak256(toHex('test-signal-receipt-1'));
    const proof2 = keccak256(toHex('test-signal-receipt-2'));
    const proof3 = keccak256(toHex('test-signal-receipt-3'));

    // 1. Compliant rebalance -> ALLOWED
    const ok = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 20_000,
      signalReceiptHash: proof1,
      strategyMemo: 'compliant-test',
    });
    expect(ok.allowed).toBe(true);
    expect(ok.verdict).toBe('ALLOWED');

    // 2. Replaying the same x402 signalReceiptHash -> REJECTED (SignalReceiptAlreadyUsed)
    const replayedReceipt = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 12_000,
      signalReceiptHash: proof1,
      strategyMemo: 'replayed-receipt',
    });
    expect(replayedReceipt.allowed).toBe(false);
    expect(replayedReceipt.errorName).toContain('SignalReceiptAlreadyUsed');

    // 3. Rogue unwhitelisted target -> REJECTED with TargetNotWhitelisted
    const rogueTarget = await executeOrSimulateTachiGuard({
      target: DEFAULT_ROGUE_UNWHITELISTED_TARGET,
      amountSats: 15_000,
      signalReceiptHash: proof2,
      strategyMemo: 'rogue-target',
    });
    expect(rogueTarget.allowed).toBe(false);
    expect(rogueTarget.errorName).toContain('TargetNotWhitelisted');

    // 4. Over hard cap -> REJECTED with ExceedsSingleTxLimit
    const overCap = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 125_000,
      signalReceiptHash: proof2,
      strategyMemo: 'over-cap',
    });
    expect(overCap.allowed).toBe(false);
    expect(overCap.errorName).toContain('ExceedsSingleTxLimit');

    // 5. Above human threshold -> ESCALATED, then ALLOWED once co-signed
    const escalated = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 42_000,
      signalReceiptHash: proof2,
      strategyMemo: 'human-gate',
    });
    expect(escalated.allowed).toBe(false);
    expect(escalated.verdict).toBe('ESCALATED');
    expect(escalated.actionHash).toBe(
      computeGuardedActionHash(DEFAULT_WHITELISTED_HEDGE_TARGET, 42_000, proof2)
    );

    const coSigned = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 42_000,
      signalReceiptHash: proof2,
      strategyMemo: 'human-gate',
      preApprovedByHuman: true,
    });
    expect(coSigned.allowed).toBe(true);

    // 6. Emergency pause circuit breaker -> REJECTED
    setLocalVaultPaused(true);
    const pausedVerdict = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 10_000,
      signalReceiptHash: proof3,
      strategyMemo: 'while-paused',
    });
    expect(pausedVerdict.allowed).toBe(false);
    expect(pausedVerdict.errorName).toContain('VaultIsPaused');
    setLocalVaultPaused(false);
  });

  it('enforces AegisSpendCapPolicy inside Hedera Agent Kit hook lifecycle', async () => {
    const policy = new AegisSpendCapPolicy(250);
    await expect(
      policy.postParamsNormalizationHook(
        {
          client: {} as never,
          context: {},
          rawParams: {},
          normalisedParams: { hbarTransfers: [{ accountId: '0.0.100', amount: 120 }] },
        } as never,
        'transfer_hbar_tool'
      )
    ).resolves.toBeUndefined();

    await expect(
      policy.postParamsNormalizationHook(
        {
          client: {} as never,
          context: {},
          rawParams: {},
          normalisedParams: { hbarTransfers: [{ accountId: '0.0.100', amount: 420 }] },
        } as never,
        'transfer_hbar_tool'
      )
    ).rejects.toThrow(/AegisFleet HBAR Spend-Cap Policy/i);
  });
});

describe('Security Controls: Stateless Serverless Approvals, Rate Limiter & Error Sanitizer', () => {
  it('recovers and resolves HMAC-signed approvals across stateless Vercel cold starts and blocks tampered snapshots', async () => {
    const proof = keccak256(toHex('stateless-vercel-proof'));
    const baseApproval = {
      id: `apr_stateless_${randomBytes(3).toString('hex')}`,
      actionHash: computeGuardedActionHash(DEFAULT_WHITELISTED_HEDGE_TARGET, 41_000, proof),
      createdAt: new Date().toISOString(),
      agentEns: 'executor.aegisfleet.eth',
      targetAddress: DEFAULT_WHITELISTED_HEDGE_TARGET,
      targetLabel: 'Aegis Sovereign BTC Hedge Pool',
      amountSats: 41_000,
      amountHbar: 180,
      thresholdSats: 35_000,
      rationale: 'Stateless serverless approval verification test.',
      x402ReceiptHash: proof,
      status: 'pending' as const,
    };
    const signedApproval = {
      ...baseApproval,
      approvalToken: signApprovalToken(baseApproval),
    };
    expect(verifyApprovalToken(signedApproval)).toBe(true);

    // Tampering with amountSats invalidates HMAC token!
    const tampered = { ...signedApproval, amountSats: 49_000 };
    expect(verifyApprovalToken(tampered)).toBe(false);
    const tamperedRes = await app.request(
      `http://localhost/api/approvals/${tampered.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', approval: tampered }),
      }
    );
    expect(tamperedRes.status).toBe(400);

    // Genuine signed snapshot resolves cleanly even though it was NEVER stored in memory!
    const validRes = await app.request(
      `http://localhost/api/approvals/${signedApproval.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', approval: signedApproval }),
      }
    );
    expect(validRes.status).toBe(200);

    // Replaying same approval ID is blocked
    const doubleRes = await app.request(
      `http://localhost/api/approvals/${signedApproval.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', approval: signedApproval }),
      }
    );
    expect(doubleRes.status).toBe(400);
  });

  it('redacts sensitive upstream URLs & 64-hex secrets from public error strings and enforces rate limits', async () => {
    const rawErr = new Error(
      'RPC failed at https://sepolia.alchemy.com/v2/secretKey123 with key 0x' + 'a'.repeat(64)
    );
    const safe = sanitizePublicError(rawErr);
    expect(safe).not.toContain('alchemy.com');
    expect(safe).not.toContain('a'.repeat(64));

    resetRateLimitsForTests();
    let hit429 = false;
    for (let i = 0; i < 28; i++) {
      const r = await app.request('http://localhost/api/policy/reset-budget', {
        method: 'POST',
        headers: {
          'x-test-ratelimit': '1',
          'x-forwarded-for': '203.0.113.77',
        },
      });
      if (r.status === 429) {
        hit429 = true;
        expect(r.headers.get('Retry-After')).toBeTruthy();
        break;
      }
    }
    expect(hit429).toBe(true);
    resetRateLimitsForTests();
  });
});

describe('SEO, GEO/AIO, AEO & Agent Discovery (A2A / MCP / x402)', () => {
  it('serves consistent 3-tool MCP (initialize + tools/list + tools/call) and A2A/x402 manifests', async () => {
    const a2a = await app.request('http://localhost/.well-known/agent.json');
    expect(a2a.status).toBe(200);
    const card = (await a2a.json()) as {
      name: string;
      agents: unknown[];
      skills: unknown[];
      documentationUrl: string;
    };
    expect(card.name).toContain('AegisFleet');
    expect(card.agents.length).toBe(3);
    expect(card.skills.length).toBe(3);
    expect(card.documentationUrl).toContain('/llms.txt');

    const a2aPlural = await app.request('http://localhost/.well-known/agents.json');
    expect(a2aPlural.status).toBe(200);

    const mcpGet = await app.request('http://localhost/api/mcp');
    const mcpGetJson = (await mcpGet.json()) as { tools: unknown[] };

    const mcpInit = await app.request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(mcpInit.status).toBe(200);

    const mcpList = await app.request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    const mcpListJson = (await mcpList.json()) as { result: { tools: Array<{ name: string }> } };
    expect(mcpListJson.result.tools.length).toBe(3);
    expect(mcpListJson.result.tools.length).toBe(mcpGetJson.tools.length);
    expect(mcpListJson.result.tools.map((t) => t.name)).toContain('buy_btc_risk_signal_x402');

    const mcpCall = await app.request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'buy_btc_risk_signal_x402' },
      }),
    });
    expect(mcpCall.status).toBe(200);
    const mcpCallJson = (await mcpCall.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpCallJson.result.content[0].text).toContain('x402');
  });

  it('ships robots.txt, sitemap.xml, llms.txt, llms-full.txt, and Schema.org JSON-LD AEO markup', () => {
    const root = process.cwd();
    expect(fs.readFileSync(path.join(root, 'public', 'robots.txt'), 'utf8')).toContain('Sitemap:');
    expect(fs.readFileSync(path.join(root, 'public', 'sitemap.xml'), 'utf8')).toContain('<urlset');
    expect(fs.readFileSync(path.join(root, 'public', 'llms.txt'), 'utf8')).toContain('GuardedBTCVault.sol');
    expect(fs.readFileSync(path.join(root, 'public', 'llms-full.txt'), 'utf8')).toContain('ENSIP-25');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('FAQPage');
    expect(html).toContain('SoftwareApplication');
    expect(html).toContain('og:title');
  });

  it('executes compliant, rogue attack, and human escalation missions end-to-end', async () => {
    const rogueRes = await app.request('http://localhost/api/mission/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'rogue_over_cap' }),
    });
    expect(rogueRes.status).toBe(200);
    const rogueData = (await rogueRes.json()) as {
      mission: { overallVerdict: string; steps: unknown[] };
    };
    expect(rogueData.mission.overallVerdict).toBe('REJECTED');
    expect(rogueData.mission.steps.length).toBe(6);

    const escRes = await app.request('http://localhost/api/mission/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'human_escalation' }),
    });
    expect(escRes.status).toBe(200);
    const escData = (await escRes.json()) as {
      mission: { overallVerdict: string; pendingApproval?: { id: string; approvalToken?: string } };
    };
    expect(escData.mission.overallVerdict).toBe('ESCALATED');
    expect(escData.mission.pendingApproval?.approvalToken).toBeTruthy();

    const approveRes = await app.request(
      `http://localhost/api/approvals/${escData.mission.pendingApproval!.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          approval: escData.mission.pendingApproval,
        }),
      }
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      resolution: { approval: { status: string } };
    };
    expect(approveJson.resolution.approval.status).toBe('approved');
  });

  it('blocks human approval execution while vault circuit breaker is frozen, normalizes Hedera Mirror timestamps, and rejects unknown MCP methods', async () => {
    // 1. Hedera Mirror Node seconds.nanos -> valid ISO-8601 UTC
    const iso = normalizeHederaTimestamp('1733324750.123456789');
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // 2. MCP unknown method returns JSON-RPC -32601
    const badMcp = await app.request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'unknown/method' }),
    });
    expect(badMcp.status).toBe(400);
    const badMcpJson = (await badMcp.json()) as { error: { code: number } };
    expect(badMcpJson.error.code).toBe(-32601);

    // 3. Emergency circuit breaker CANNOT be bypassed by co-signing a queued approval
    const escRes = await app.request('http://localhost/api/mission/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'human_escalation' }),
    });
    const escData = (await escRes.json()) as {
      mission: { pendingApproval: { id: string; approvalToken: string } };
    };
    setLocalVaultPaused(true);
    const blockedApprove = await app.request(
      `http://localhost/api/approvals/${escData.mission.pendingApproval.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          approval: escData.mission.pendingApproval,
        }),
      }
    );
    expect(blockedApprove.status).toBe(400);
    setLocalVaultPaused(false);
  });
});
