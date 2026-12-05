import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPublicClient, createWalletClient, http, formatEther, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { getDeploymentConfig } from '../shared/deployments.js';

const MOCK_USDC_SEPOLIA = '0x240b0316Df57887DBBE58b586508b19e633a14aa' as const;
const ENSV2_REGISTRAR_SEPOLIA = '0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3' as const;
const ERC20_ABI = parseAbi([
  'function mint(address to, uint256 amount) external',
  'function approve(address spender, uint256 amount) external returns (bool)',
  'function balanceOf(address account) external view returns (uint256)',
]);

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

function getEnsCliInvocation(): { cmd: string; baseArgs: string[] } {
  const localBin = process.env.ENS_CLI_BIN;
  if (localBin && fs.existsSync(localBin)) {
    return { cmd: process.execPath, baseArgs: [localBin] };
  }
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return {
    cmd: npxCmd,
    baseArgs: ['-y', 'https://pkg.pr.new/ensdomains/ens-cli/@ensdomains/cli@main'],
  };
}

function runEnsCliJson<T = Record<string, unknown>>(args: string[]): T {
  const { cmd, baseArgs } = getEnsCliInvocation();
  const fullArgs = [...baseArgs, ...args, '--chain', 'sepolia', '--format', 'json'];
  const stdout = execFileSync(cmd, fullArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 10 * 1024 * 1024,
  });
  const jsonStart = stdout.indexOf('{');
  if (jsonStart === -1) {
    throw new Error(`ens-cli returned non-JSON for [${args.join(' ')}]: ${stdout}`);
  }
  return JSON.parse(stdout.slice(jsonStart)) as T;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  loadEnvLocal();
  const cfg = getDeploymentConfig();
  const rawKey = process.env.SEPOLIA_PRIVATE_KEY;
  if (!rawKey) throw new Error('Missing SEPOLIA_PRIVATE_KEY in .env.local');

  const key = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
  const account = privateKeyToAccount(key);
  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(cfg.sepolia.rpcUrl),
  });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(cfg.sepolia.rpcUrl),
  });

  const parent = cfg.sepolia.parentDomain;
  const registryAddr = cfg.sepolia.erc8004RegistryAddress;
  const bal = await publicClient.getBalance({ address: account.address });
  console.log(`[ENSv2] Owner: ${account.address} | Balance: ${formatEther(bal)} ETH | Domain: ${parent}`);

  async function sendCalldata(label: string, payload: { to?: string; data?: string; value?: string }) {
    if (!payload.to || !payload.data) {
      throw new Error(`Missing to/data in payload for ${label}`);
    }
    const hash = await walletClient.sendTransaction({
      to: payload.to as `0x${string}`,
      data: payload.data as `0x${string}`,
      value: BigInt(payload.value || '0'),
    });
    console.log(`[ENSv2] Sent ${label}: ${hash}`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') {
      throw new Error(`${label} reverted (tx=${hash})`);
    }
    console.log(`[ENSv2] [OK] Confirmed ${label} in block #${receipt.blockNumber}`);
    return hash;
  }

  // 1. Deploy ENSv2 OwnedResolver
  const resolverRes = runEnsCliJson<{
    resolver: string;
    alreadyDeployed: boolean;
    to?: string;
    data?: string;
    value?: string;
  }>(['resolver', 'deploy', account.address]);
  const ownedResolver = resolverRes.resolver as `0x${string}`;
  console.log(`[ENSv2] OwnedResolver: ${ownedResolver} (alreadyDeployed=${resolverRes.alreadyDeployed})`);
  if (!resolverRes.alreadyDeployed) {
    await sendCalldata('Deploy OwnedResolver', resolverRes);
  }

  // 2. Deploy ENSv2 UserRegistry subregistry for parent domain
  const subregRes = runEnsCliJson<{
    subregistry: string;
    alreadyDeployed: boolean;
    alreadySet: boolean;
    to?: string;
    data?: string;
    value?: string;
  }>(['subregistry', 'deploy', parent, '--deployer', account.address]);
  const userRegistry = subregRes.subregistry as `0x${string}`;
  console.log(`[ENSv2] UserRegistry: ${userRegistry} (alreadyDeployed=${subregRes.alreadyDeployed})`);
  if (!subregRes.alreadyDeployed) {
    await sendCalldata('Deploy UserRegistry', subregRes);
  }

  // 3. Check availability and register parent ENSv2 domain if available
  const avail = runEnsCliJson<{ available: boolean }>(['available', parent]);
  console.log(`[ENSv2] ${parent} available=${avail.available}`);
  if (avail.available) {
    const usdcBal = await publicClient.readContract({
      address: MOCK_USDC_SEPOLIA,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [account.address],
    });
    const mintAmount = 10_000_000n; // 10 MockUSDC (covers 8.000021 USDC + buffer)
    if (usdcBal < mintAmount) {
      const mintHash = await walletClient.writeContract({
        address: MOCK_USDC_SEPOLIA,
        abi: ERC20_ABI,
        functionName: 'mint',
        args: [account.address, mintAmount],
      });
      await publicClient.waitForTransactionReceipt({ hash: mintHash });
      console.log(`[ENSv2] [OK] Minted 10 MockUSDC for ENSv2 registration (tx=${mintHash})`);
    }

    const approveHash = await walletClient.writeContract({
      address: MOCK_USDC_SEPOLIA,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [ENSV2_REGISTRAR_SEPOLIA, mintAmount],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveHash });
    console.log(`[ENSv2] [OK] Approved ENSv2 Registrar to spend MockUSDC (tx=${approveHash})`);

    const commitRes = runEnsCliJson<{
      to: string;
      data: string;
      value: string;
      secret: string;
    }>([
      'register',
      'commit',
      parent,
      '--owner',
      account.address,
      '--resolver',
      ownedResolver,
      '--subregistry',
      userRegistry,
    ]);
    await sendCalldata(`Commit ${parent}`, commitRes);

    console.log('[ENSv2] Waiting 65s for ENSv2 commit-reveal maturity...');
    await sleep(65_000);

    const revealRes = runEnsCliJson<{
      to: string;
      data: string;
      value: string;
    }>([
      'register',
      'reveal',
      parent,
      '--owner',
      account.address,
      '--secret',
      commitRes.secret,
      '--resolver',
      ownedResolver,
      '--subregistry',
      userRegistry,
    ]);
    await sendCalldata(`Reveal & Register ${parent}`, revealRes);
  } else {
    // Ensure subregistry is attached if domain already existed
    if (!subregRes.alreadySet) {
      const setSubreg = runEnsCliJson<{ to: string; data: string; value: string }>([
        'subregistry',
        'set',
        parent,
        '--registry',
        userRegistry,
      ]);
      await sendCalldata(`Attach UserRegistry to ${parent}`, setSubreg);
    }
  }

  // 4. Create the 3 ENSv2 fleet subnames
  const subnames = [
    {
      name: `sentinel.${parent}`,
      agentId: 1,
      context:
        'Monitors live BTC/ETH/HBAR volatility, liquidation health factors, and triggers x402 risk queries.',
      mcp: `${cfg.appBaseUrl}/api/mcp`,
      payment: 'HBAR (Hedera Testnet)',
      uaid: 'uaid:aid:hedera-testnet:aegisfleet-sentinel-01',
    },
    {
      name: `oracle.${parent}`,
      agentId: 2,
      context:
        'Sells cryptographically signed BTC & DeFi liquidation risk signals per call over HTTP x402.',
      mcp: `${cfg.appBaseUrl}/api/x402/btc-risk-signal`,
      payment: 'aSIG / USDC (x402 Exact)',
      uaid: 'uaid:aid:hedera-testnet:aegisfleet-oracle-02',
    },
    {
      name: `executor.${parent}`,
      agentId: 3,
      context:
        'Submits policy-bounded rebalances to Tachi GuardedBTCVault & HederaDeFiGuard and commits HCS audit proofs.',
      mcp: `${cfg.appBaseUrl}/api/mcp`,
      payment: 'BTC VTXO / HBAR (Vault Policy Guarded)',
      uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
    },
  ];

  for (const sub of subnames) {
    try {
      const whois = runEnsCliJson<{ owner?: string | null }>(['whois', sub.name]);
      if (whois.owner && whois.owner.toLowerCase() === account.address.toLowerCase()) {
        console.log(`[ENSv2] Subname ${sub.name} already owned by ${account.address}`);
        continue;
      }
    } catch {
      // Not created yet
    }
    const createRes = runEnsCliJson<{ to: string; data: string; value: string }>([
      'subname',
      'create',
      sub.name,
      '--owner',
      account.address,
      '--resolver',
      ownedResolver,
    ]);
    await sendCalldata(`Create subname ${sub.name}`, createRes);
  }

  // 5. Batch-set parent records + ENSIP-25/26/28/31 records on all 3 subnames
  const parentRecords = [
    { type: 'address', address: account.address, coinType: 60 },
    { type: 'text', key: 'url', value: cfg.appBaseUrl },
    {
      type: 'text',
      key: 'description',
      value:
        'AegisFleet: Autonomous policy-guarded BTC & DeFi multi-agent treasury across Tachi Bitcoin Signet, ENSv2 Sepolia, and Hedera Testnet.',
    },
    { type: 'text', key: 'agent.a2a', value: `${cfg.appBaseUrl}/.well-known/agent.json` },
    { type: 'text', key: 'agent.mcp', value: `${cfg.appBaseUrl}/api/mcp` },
  ];
  const parentBatch = runEnsCliJson<{ to: string; data: string; value: string }>([
    'set',
    'batch',
    parent,
    '--resolver',
    ownedResolver,
    '--data',
    JSON.stringify(parentRecords),
  ]);
  await sendCalldata(`Set batch records on ${parent}`, parentBatch);

  for (const sub of subnames) {
    const ensip25Key = `agent-registration[${registryAddr}][${sub.agentId}]`;
    const records = [
      { type: 'address', address: account.address, coinType: 60 },
      { type: 'text', key: ensip25Key, value: '1' },
      { type: 'text', key: 'agent-context', value: sub.context },
      { type: 'text', key: 'agent.mcp', value: sub.mcp },
      { type: 'text', key: 'agent.a2a', value: `${cfg.appBaseUrl}/.well-known/agent.json` },
      { type: 'text', key: 'payment-preference', value: sub.payment },
      { type: 'text', key: 'hcs.uaid', value: sub.uaid },
      { type: 'text', key: 'account[11155111][0]', value: account.address },
      { type: 'text', key: 'account[296][0]', value: cfg.hedera.accountId },
    ];
    const batchRes = runEnsCliJson<{ to: string; data: string; value: string }>([
      'set',
      'batch',
      sub.name,
      '--resolver',
      ownedResolver,
      '--data',
      JSON.stringify(records),
    ]);
    await sendCalldata(`Set ENSIP-25/26/28/31 batch on ${sub.name}`, batchRes);
  }

  // 6. Live on-chain verification via UniversalResolver V2!
  console.log('\n[ENSv2] Verifying live resolution via Sepolia UniversalResolver V2...');
  for (const sub of subnames) {
    const ensip25Key = `agent-registration[${registryAddr}][${sub.agentId}]`;
    const [ctx, reg, mcp, pay] = await Promise.all([
      publicClient.getEnsText({
        name: sub.name,
        key: 'agent-context',
        universalResolverAddress: cfg.sepolia.universalResolver,
      }),
      publicClient.getEnsText({
        name: sub.name,
        key: ensip25Key,
        universalResolverAddress: cfg.sepolia.universalResolver,
      }),
      publicClient.getEnsText({
        name: sub.name,
        key: 'agent.mcp',
        universalResolverAddress: cfg.sepolia.universalResolver,
      }),
      publicClient.getEnsText({
        name: sub.name,
        key: 'payment-preference',
        universalResolverAddress: cfg.sepolia.universalResolver,
      }),
    ]);
    console.log(`[VERIFY] ${sub.name}:`);
    console.log(`  ENSIP-25 (${ensip25Key}) = ${reg}`);
    console.log(`  ENSIP-26 agent-context = ${ctx}`);
    console.log(`  ENSIP-26 agent.mcp = ${mcp}`);
    console.log(`  ENSIP-31 payment-preference = ${pay}`);
  }

  console.log('\n=== ENSv2 SEPOLIA DEPLOYMENT COMPLETE ===');
  console.log(`ENS_PARENT_NAME=${parent}`);
  console.log(`ENS_RESOLVER_ADDRESS=${ownedResolver}`);
  console.log(`ENS_SUBREGISTRY_ADDRESS=${userRegistry}`);
}

main().catch((err) => {
  console.error('[ENSv2 registration error]', err);
  process.exit(1);
});
