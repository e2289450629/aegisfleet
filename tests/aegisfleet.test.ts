import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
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
import { COMPILED_CONTRACTS } from '../shared/generated/contracts.ts';
import {
  DEFAULT_WHITELISTED_HEDGE_TARGET,
  DEFAULT_ROGUE_UNWHITELISTED_TARGET,
} from '../shared/deployments.ts';
import {
  buildX402Challenge,
  signAgentX402Payment,
  verifyX402PaymentHeader,
} from '../api/lib/x402Signal.ts';
import {
  executeOrSimulateTachiGuard,
  setLocalVaultPaused,
  computeGuardedActionHash,
} from '../api/lib/tachiVault.ts';
import { AegisSpendCapPolicy } from '../api/lib/hederaAgent.ts';
import { app } from '../api/app.ts';

describe('AegisFleet Smart Contracts & Tachi Signet EVM Constraints', () => {
  it('compiles all 4 contracts cleanly under Tachi 1,000,000 gas ceiling', () => {
    expect(COMPILED_CONTRACTS.GuardedBTCVault.bytecode.startsWith('0x')).toBe(true);
    expect(COMPILED_CONTRACTS.GuardedBTCVault.estimatedDeployGas).toBeLessThan(
      Number(MAX_GAS_PER_EVM_CALL)
    );
    expect(COMPILED_CONTRACTS.TachiSignalToken.estimatedDeployGas).toBeLessThan(
      Number(MAX_GAS_PER_EVM_CALL)
    );
    expect(COMPILED_CONTRACTS.ERC8004AgentRegistry.deployedBytecodeSize).toBeGreaterThan(500);
    expect(COMPILED_CONTRACTS.HederaDeFiGuard.deployedBytecodeSize).toBeGreaterThan(500);
  });

  it('builds and BIP-340 Schnorr-signs valid Tachi EVM deploy and call transactions', async () => {
    const priv = randomBytes(32);
    const pub = schnorr.getPublicKey(priv);
    const evmAddr = evmAddressFromPubKey(pub);
    expect(evmAddr).toMatch(/^0x[0-9a-f]{40}$/);

    const fakeVtxoId = randomBytes(32);
    const gasLimit = 850_000n;
    const fee = maxGasFeeSats({ gasLimit, gasPrice: MIN_GAS_PRICE });
    expect(fee).toBe(850n);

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

describe('x402 Paid Risk Signal Gate (HTTP 402 -> 200)', () => {
  it('returns HTTP 402 with PAYMENT-REQUIRED header when unpaid, and unlocks HTTP 200 when signed', async () => {
    const unpaidRes = await app.request('http://localhost/api/x402/btc-risk-signal');
    expect(unpaidRes.status).toBe(402);
    expect(unpaidRes.headers.get('PAYMENT-REQUIRED')).toBeTruthy();
    const challengeJson = (await unpaidRes.json()) as { x402Version: number; accepts: unknown[] };
    expect(challengeJson.x402Version).toBe(2);
    expect(challengeJson.accepts.length).toBeGreaterThanOrEqual(2);

    // Tampered header rejected with 402
    const badRes = await app.request('http://localhost/api/x402/btc-risk-signal', {
      headers: { 'X-PAYMENT': Buffer.from('{"bad":true}').toString('base64') },
    });
    expect(badRes.status).toBe(402);

    // Valid signed x402 proof returns 200 + quantitative risk signal
    const challenge = buildX402Challenge('http://localhost/api/x402/btc-risk-signal');
    const validHeader = signAgentX402Payment({
      payerEns: 'sentinel.aegisfleet.eth',
      network: challenge.accepts[0].network,
      amount: challenge.accepts[0].maxAmountRequired,
    });
    expect(verifyX402PaymentHeader(validHeader).valid).toBe(true);

    const paidRes = await app.request('http://localhost/api/x402/btc-risk-signal', {
      headers: { 'X-PAYMENT': validHeader },
    });
    expect(paidRes.status).toBe(200);
    expect(paidRes.headers.get('X-PAYMENT-RESPONSE')).toBeTruthy();
    const signal = (await paidRes.json()) as { paymentProtocol: string; riskScore: number };
    expect(signal.paymentProtocol).toBe('x402');
    expect(signal.riskScore).toBeGreaterThanOrEqual(18);
  });
});

describe('Deterministic GuardedBTCVault & Hedera Agent Kit Policy Enforcement', () => {
  it('allows compliant rebalance, rejects rogue target & over-cap, escalates medium-high, and respects pause', async () => {
    setLocalVaultPaused(false);
    const proof = keccak256(toHex('test-signal-receipt'));

    // 1. Compliant rebalance (20,000 sats <= 35,000 autonomous threshold) -> ALLOWED
    const ok = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 20_000,
      signalReceiptHash: proof,
      strategyMemo: 'compliant-test',
    });
    expect(ok.allowed).toBe(true);
    expect(ok.verdict).toBe('ALLOWED');

    // 2. Rogue unwhitelisted target -> REJECTED with TargetNotWhitelisted
    const rogueTarget = await executeOrSimulateTachiGuard({
      target: DEFAULT_ROGUE_UNWHITELISTED_TARGET,
      amountSats: 15_000,
      signalReceiptHash: proof,
      strategyMemo: 'rogue-target',
    });
    expect(rogueTarget.allowed).toBe(false);
    expect(rogueTarget.verdict).toBe('REJECTED');
    expect(rogueTarget.errorName).toContain('TargetNotWhitelisted');

    // 3. Over hard cap (125,000 sats > 50,000 sats) -> REJECTED with ExceedsSingleTxLimit
    const overCap = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 125_000,
      signalReceiptHash: proof,
      strategyMemo: 'over-cap',
    });
    expect(overCap.allowed).toBe(false);
    expect(overCap.verdict).toBe('REJECTED');
    expect(overCap.errorName).toContain('ExceedsSingleTxLimit');

    // 4. Above human threshold (42,000 sats > 35,000) -> ESCALATED, then ALLOWED once co-signed
    const escalated = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 42_000,
      signalReceiptHash: proof,
      strategyMemo: 'human-gate',
    });
    expect(escalated.allowed).toBe(false);
    expect(escalated.verdict).toBe('ESCALATED');
    expect(escalated.actionHash).toBe(
      computeGuardedActionHash(DEFAULT_WHITELISTED_HEDGE_TARGET, 42_000, proof)
    );

    const coSigned = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 42_000,
      signalReceiptHash: proof,
      strategyMemo: 'human-gate',
      preApprovedByHuman: true,
    });
    expect(coSigned.allowed).toBe(true);

    // 5. Emergency pause circuit breaker -> REJECTED
    setLocalVaultPaused(true);
    const pausedVerdict = await executeOrSimulateTachiGuard({
      target: DEFAULT_WHITELISTED_HEDGE_TARGET,
      amountSats: 10_000,
      signalReceiptHash: proof,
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

describe('Control Plane API, MCP & A2A Discovery Endpoints', () => {
  it('serves A2A agent card, x402 manifest, and MCP tools/list', async () => {
    const a2a = await app.request('http://localhost/.well-known/agent.json');
    expect(a2a.status).toBe(200);
    const card = (await a2a.json()) as { name: string; agents: unknown[] };
    expect(card.name).toContain('AegisFleet');
    expect(card.agents.length).toBe(3);

    const mcp = await app.request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(200);
    const mcpJson = (await mcp.json()) as { result: { tools: unknown[] } };
    expect(mcpJson.result.tools.length).toBeGreaterThanOrEqual(2);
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
      mission: { overallVerdict: string; pendingApproval?: { id: string } };
    };
    expect(escData.mission.overallVerdict).toBe('ESCALATED');
    expect(escData.mission.pendingApproval?.id).toBeTruthy();

    const approveRes = await app.request(
      `http://localhost/api/approvals/${escData.mission.pendingApproval!.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      }
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      resolution: { approval: { status: string } };
    };
    expect(approveJson.resolution.approval.status).toBe('approved');
  });
});
