import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { COMPILED_CONTRACTS } from '../shared/generated/contracts.js';
import { getDeploymentConfig } from '../shared/deployments.js';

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

async function main() {
  loadEnvLocal();
  const cfg = getDeploymentConfig();
  const rawKey = process.env.SEPOLIA_PRIVATE_KEY;
  if (!rawKey) {
    throw new Error('Missing SEPOLIA_PRIVATE_KEY in .env.local (use dedicated $0 testnet burner only!).');
  }
  const normalizedKey = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
  const account = privateKeyToAccount(normalizedKey);

  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(cfg.sepolia.rpcUrl),
  });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(cfg.sepolia.rpcUrl),
  });

  const balance = await publicClient.getBalance({ address: account.address });
  console.log(`[Sepolia] Deployer: ${account.address} | Balance: ${formatEther(balance)} ETH`);
  if (balance === 0n) {
    throw new Error('Sepolia burner account has 0 ETH.');
  }

  // 1. Deploy ERC8004AgentRegistry
  const registryArtifact = COMPILED_CONTRACTS.ERC8004AgentRegistry;
  console.log('[Sepolia] Deploying ERC8004AgentRegistry...');
  const deployHash = await walletClient.deployContract({
    abi: registryArtifact.abi,
    bytecode: registryArtifact.bytecode,
    args: [],
  });
  const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
  const registryAddress = deployReceipt.contractAddress!;
  console.log(`[Sepolia] [OK] ERC8004AgentRegistry deployed at ${registryAddress} (tx=${deployHash})`);

  // 2. Register 3 Fleet Agents with ENSv2 subnames, HCS-14 UAIDs & EAC role bitmasks
  const fleetAgents = [
    {
      ensName: `sentinel.${cfg.sepolia.parentDomain}`,
      hcs14Uaid: `uaid:aid:hedera-testnet:aegisfleet-sentinel-01`,
      mcpEndpoint: `${cfg.appBaseUrl}/api/mcp`,
      roleMask: 1n, // ROLE_MONITOR
    },
    {
      ensName: `oracle.${cfg.sepolia.parentDomain}`,
      hcs14Uaid: `uaid:aid:hedera-testnet:aegisfleet-oracle-02`,
      mcpEndpoint: `${cfg.appBaseUrl}/api/x402/btc-risk-signal`,
      roleMask: 2n, // ROLE_SIGNAL_ORACLE
    },
    {
      ensName: `executor.${cfg.sepolia.parentDomain}`,
      hcs14Uaid: `uaid:aid:hedera-testnet:aegisfleet-executor-03`,
      mcpEndpoint: `${cfg.appBaseUrl}/api/mcp`,
      roleMask: 5n, // ROLE_MONITOR | ROLE_EXECUTE_VAULT
    },
  ];

  for (let i = 0; i < fleetAgents.length; i++) {
    const ag = fleetAgents[i];
    const hash = await walletClient.writeContract({
      address: registryAddress,
      abi: registryArtifact.abi,
      functionName: 'registerAgent',
      args: [account.address, ag.ensName, ag.hcs14Uaid, ag.mcpEndpoint, ag.roleMask],
    });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`[Sepolia] [OK] Registered Agent #${i + 1}: ${ag.ensName} (tx=${hash})`);
  }

  console.log('\nAdd to .env.local:');
  console.log(`ERC8004_REGISTRY_ADDRESS=${registryAddress}`);
  console.log(`Explorer: https://sepolia.etherscan.io/address/${registryAddress}`);
}

main().catch((err) => {
  console.error('[Sepolia deploy error]', err);
  process.exit(1);
});
