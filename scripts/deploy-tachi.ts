import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import {
  TachiClient,
  buildDeployTx,
  buildCallTx,
  signEVMTx,
  evmTxHash,
  evmAddressFromPubKey,
  contractAddress,
  maxGasFeeSats,
  bytesToHex,
  MIN_GAS_PRICE,
} from '@tachibtc/tachi-sdk-ts';
import { encodeDeployData, encodeFunctionData, keccak256, toHex } from 'viem';
import { COMPILED_CONTRACTS } from '../shared/generated/contracts.js';
import {
  DEFAULT_WHITELISTED_HEDGE_TARGET,
  DEFAULT_ROGUE_UNWHITELISTED_TARGET,
} from '../shared/deployments.js';

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[k]) process.env[k] = v;
  }
}

async function waitForReceipt(client: TachiClient, hash: string, maxTries = 30) {
  for (let i = 0; i < maxTries; i++) {
    try {
      const receipt = await client.getEvmReceipt(hash);
      if (receipt) return receipt;
    } catch {
      // pending
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for Tachi EVM receipt: ${hash}`);
}

async function main() {
  loadEnvLocal();
  const baseUrl = process.env.TACHI_RPC_URL || 'https://rpc-signet.tachibtc.com';
  const client = new TachiClient({ baseUrl });

  const health = await client.getHealth();
  console.log(`[Tachi] Connected to ${baseUrl} -> status=${health.status}, validators=${health.validators}`);

  let privHex = (process.env.TACHI_SIGNET_PRIVATE_KEY || '').replace(/^0x/, '');
  if (!privHex) {
    privHex = randomBytes(32).toString('hex');
    console.log('\n[Tachi] No TACHI_SIGNET_PRIVATE_KEY in .env.local.');
    console.log('[Tachi] Generated fresh dedicated Signet test keypair (save to .env.local):');
    console.log(`TACHI_SIGNET_PRIVATE_KEY=${privHex}`);
  }

  const privBytes = Buffer.from(privHex, 'hex');
  const xOnlyPub = schnorr.getPublicKey(privBytes);
  const pubHex = bytesToHex(xOnlyPub);
  const evmAddr = evmAddressFromPubKey(xOnlyPub);

  console.log(`[Tachi] X-only PubKey: ${pubHex}`);
  console.log(`[Tachi] Derived EVM Address: ${evmAddr}`);

  const vtxosResp = await client.getAddressVtxos(pubHex);
  const unspent = [...(vtxosResp.vtxos ?? [])].sort((a, b) =>
    BigInt(b.amount ?? 0) > BigInt(a.amount ?? 0) ? 1 : -1
  );
  const totalSats = unspent.reduce((acc, v) => acc + BigInt(v.amount ?? 0), 0n);
  console.log(`[Tachi] Unspent VTXOs: ${unspent.length}, Total: ${totalSats} sats (largest=${unspent[0]?.amount ?? 0})`);

  if (unspent.length === 0 || totalSats < 2500n) {
    console.log('\n[Tachi] Need Signet VTXOs (>= 2,500 sats) to deploy GuardedBTCVault & TachiSignalToken.');
    console.log('[Tachi] Request Signet test sats for pubkey in Tachi Telegram / Faucet, then re-run `npm run deploy:tachi`.');
    return;
  }

  const signer = (digest: Uint8Array) => schnorr.sign(digest, privBytes);

  // 1. Deploy GuardedBTCVault
  const vaultArtifact = COMPILED_CONTRACTS.GuardedBTCVault;
  const initCode = encodeDeployData({
    abi: vaultArtifact.abi,
    bytecode: vaultArtifact.bytecode,
    args: [
      evmAddr as `0x${string}`, // agent
      DEFAULT_WHITELISTED_HEDGE_TARGET, // initial whitelisted hedge target
      500_000n, // initial vault reserve sats
      50_000n, // maxSingleTxAmount
      150_000n, // dailySpendLimit
      35_000n, // humanApprovalThreshold
    ],
  });

  const simDeploy = await client.evmCall({ from: evmAddr, data: initCode });
  console.log(`[Tachi] Simulated GuardedBTCVault deploy: status=${simDeploy.status}, gas_used=${simDeploy.gas_used}`);
  if (simDeploy.status !== 1) {
    throw new Error(`GuardedBTCVault deploy simulation failed: ${JSON.stringify(simDeploy)}`);
  }

  const gasLimit = BigInt(Math.min(995_000, Math.max(820_000, Number(simDeploy.gas_used || 910_000) + 55_000)));
  const nonce = await client.getEvmNonce(pubHex);
  const feeReserve = maxGasFeeSats({ gasLimit, gasPrice: MIN_GAS_PRICE });
  const chosen = unspent[0];
  const changeSats = BigInt(chosen.amount) - feeReserve;
  if (changeSats < 0n) {
    throw new Error(`Largest VTXO (${chosen.amount} sats) is smaller than gas reserve (${feeReserve} sats).`);
  }

  const deployTx = buildDeployTx({
    inputs: [chosen.id],
    outputs: changeSats > 0n ? [{ owner: xOnlyPub, amount: changeSats }] : [],
    pubKey: xOnlyPub,
    nonce,
    gasLimit,
    gasPrice: MIN_GAS_PRICE,
    initCode,
  });

  const signedDeploy = await signEVMTx(deployTx, signer);
  const deployHash = await evmTxHash(signedDeploy);
  const expectedAddr = contractAddress(evmAddr, nonce);
  console.log(`[Tachi] Broadcasting GuardedBTCVault deploy tx=${deployHash} -> expected=${expectedAddr}`);
  const broadcastResp = await client.sendEvmTx(signedDeploy);
  console.log('[Tachi] Broadcast response:', JSON.stringify(broadcastResp));

  const receipt = await waitForReceipt(client, deployHash);
  if (receipt.status !== 1) {
    throw new Error(`GuardedBTCVault deploy reverted on-chain: ${JSON.stringify(receipt)}`);
  }
  const deployedVault = receipt.contract_address || expectedAddr;
  const liveCode = await client.getEvmCode(deployedVault);
  if (!liveCode.code || liveCode.code === '0x' || liveCode.code.length < 100) {
    throw new Error(`GuardedBTCVault bytecode missing at ${deployedVault}`);
  }
  console.log(`[Tachi] [OK] GuardedBTCVault LIVE at ${deployedVault} (status=${receipt.status}, gas=${receipt.gas_used}, runtimeBytes=${(liveCode.code.length - 2) / 2})`);
  console.log(`[Tachi] Explorer: https://signet.tachibtcscan.com/tx/${deployHash}`);

  // 1b. Reuse or Deploy TachiSignalToken (aSIG ERC-20) for x402 paid BTC risk signal settlement
  let deployedSignalToken = (process.env.TACHI_SIGNAL_TOKEN_ADDRESS || '').trim();
  if (deployedSignalToken) {
    const existingTokenCode = await client.getEvmCode(deployedSignalToken);
    if (!existingTokenCode.code || existingTokenCode.code === '0x') {
      deployedSignalToken = '';
    } else {
      console.log(`[Tachi] [OK] Reusing verified live TachiSignalToken (aSIG) at ${deployedSignalToken}`);
    }
  }
  const tokenVtxos = [...((await client.getAddressVtxos(pubHex)).vtxos ?? [])].sort((a, b) =>
    BigInt(b.amount ?? 0) > BigInt(a.amount ?? 0) ? 1 : -1
  );
  if (!deployedSignalToken && tokenVtxos.length > 0 && BigInt(tokenVtxos[0].amount) >= 700n) {
    const tokenArtifact = COMPILED_CONTRACTS.TachiSignalToken;
    const tokenInit = encodeDeployData({
      abi: tokenArtifact.abi,
      bytecode: tokenArtifact.bytecode,
      args: [1_000_000_000_000n], // 1,000,000 aSIG (6 decimals)
    });
    const tokenGasLimit = 560_000n;
    const tokenNonce = await client.getEvmNonce(pubHex);
    const tokenFee = maxGasFeeSats({ gasLimit: tokenGasLimit, gasPrice: MIN_GAS_PRICE });
    const tokenChange = BigInt(tokenVtxos[0].amount) - tokenFee;
    if (tokenChange >= 0n) {
      const tokenTx = buildDeployTx({
        inputs: [tokenVtxos[0].id],
        outputs: tokenChange > 0n ? [{ owner: xOnlyPub, amount: tokenChange }] : [],
        pubKey: xOnlyPub,
        nonce: tokenNonce,
        gasLimit: tokenGasLimit,
        gasPrice: MIN_GAS_PRICE,
        initCode: tokenInit,
      });
      const signedToken = await signEVMTx(tokenTx, signer);
      const tokenHash = await evmTxHash(signedToken);
      const expectedTokenAddr = contractAddress(evmAddr, tokenNonce);
      await client.sendEvmTx(signedToken);
      const tokenReceipt = await waitForReceipt(client, tokenHash);
      if (tokenReceipt.status !== 1) {
        throw new Error(`TachiSignalToken deploy reverted: ${JSON.stringify(tokenReceipt)}`);
      }
      deployedSignalToken = tokenReceipt.contract_address || expectedTokenAddr;
      console.log(
        `[Tachi] [OK] TachiSignalToken (aSIG) LIVE at ${deployedSignalToken} (tx=${tokenHash}, gas=${tokenReceipt.gas_used})`
      );
    }
  }

  // 2. Verify 1 ALLOWED & 1 REJECTED via live evmCall immediately
  const receiptProof = keccak256(toHex('aegisfleet-genesis-x402-proof'));
  const allowedCall = encodeFunctionData({
    abi: vaultArtifact.abi,
    functionName: 'executeGuardedRebalance',
    args: [DEFAULT_WHITELISTED_HEDGE_TARGET, 20_000n, receiptProof, 'Genesis compliant hedge'],
  });
  const simAllowed = await client.evmCall({ from: evmAddr, to: deployedVault, data: allowedCall });
  console.log(`[Tachi] Live Guard Check (ALLOWED 20,000 sats): status=${simAllowed.status}, gas=${simAllowed.gas_used}`);

  const rejectedCall = encodeFunctionData({
    abi: vaultArtifact.abi,
    functionName: 'executeGuardedRebalance',
    args: [DEFAULT_ROGUE_UNWHITELISTED_TARGET, 95_000n, receiptProof, 'Rogue over-cap drain attempt'],
  });
  const simRejected = await client.evmCall({ from: evmAddr, to: deployedVault, data: rejectedCall });
  console.log(`[Tachi] Live Guard Check (REJECTED rogue target/over-cap): status=${simRejected.status}, return_data=${simRejected.return_data}`);

  // 3. Also send 1 live compliant rebalance tx if we still have a fresh VTXO
  const refreshedVtxos = [...((await client.getAddressVtxos(pubHex)).vtxos ?? [])].sort((a, b) =>
    BigInt(b.amount ?? 0) > BigInt(a.amount ?? 0) ? 1 : -1
  );
  if (refreshedVtxos.length > 0 && BigInt(refreshedVtxos[0].amount) >= 500n) {
    const callNonce = await client.getEvmNonce(pubHex);
    const callGasLimit = 250_000n;
    const callFee = maxGasFeeSats({ gasLimit: callGasLimit, gasPrice: MIN_GAS_PRICE });
    const callChange = BigInt(refreshedVtxos[0].amount) - callFee;
    const callTx = buildCallTx({
      inputs: [refreshedVtxos[0].id],
      outputs: callChange > 0n ? [{ owner: xOnlyPub, amount: callChange }] : [],
      pubKey: xOnlyPub,
      nonce: callNonce,
      gasLimit: callGasLimit,
      gasPrice: MIN_GAS_PRICE,
      to: deployedVault,
      data: allowedCall,
    });
    const signedCall = await signEVMTx(callTx, signer);
    const callHash = await evmTxHash(signedCall);
    await client.sendEvmTx(signedCall);
    const callReceipt = await waitForReceipt(client, callHash);
    console.log(`[Tachi] [OK] Live compliant rebalance confirmed: tx=${callHash} (status=${callReceipt.status}, gas=${callReceipt.gas_used})`);
  }

  console.log('\nAdd to .env.local:');
  console.log(`TACHI_VAULT_ADDRESS=${deployedVault}`);
  if (deployedSignalToken) {
    console.log(`TACHI_SIGNAL_TOKEN_ADDRESS=${deployedSignalToken}`);
  }
}

main().catch((err) => {
  console.error('[Tachi deploy error]', err);
  process.exit(1);
});
