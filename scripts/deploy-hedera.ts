import fs from 'node:fs';
import path from 'node:path';
import { Client, AccountId, PrivateKey } from '@hiero-ledger/sdk';
import { HederaAgentAPI, ToolDiscovery, AgentMode } from '@hashgraph/hedera-agent-kit';
import {
  coreConsensusPlugin,
  coreAccountQueryPlugin,
  CREATE_TOPIC_TOOL,
  SUBMIT_TOPIC_MESSAGE_TOOL,
  GET_HBAR_BALANCE_QUERY_TOOL,
} from '@hashgraph/hedera-agent-kit/plugins';
import { RejectToolPolicy } from '@hashgraph/hedera-agent-kit/policies';
import { createPublicClient, createWalletClient, http, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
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

const hederaTestnetChain = defineChain({
  id: 296,
  name: 'Hedera Testnet',
  nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
  rpcUrls: { default: { http: ['https://testnet.hashio.io/api'] } },
  blockExplorers: { default: { name: 'HashScan', url: 'https://hashscan.io/testnet' } },
});

function parseHederaEcdsaKey(raw: string): PrivateKey {
  const clean = raw.replace(/^0x/, '');
  return PrivateKey.fromStringECDSA(clean);
}

async function main() {
  loadEnvLocal();
  const cfg = getDeploymentConfig();
  const accountIdStr = process.env.HEDERA_ACCOUNT_ID;
  const rawKey = process.env.HEDERA_PRIVATE_KEY;
  if (!accountIdStr || !rawKey) {
    throw new Error('Missing HEDERA_ACCOUNT_ID or HEDERA_PRIVATE_KEY in .env.local.');
  }

  const operatorKey = parseHederaEcdsaKey(rawKey);
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountIdStr), operatorKey);

  // Use official @hashgraph/hedera-agent-kit v4.2.0 with Policies & Core Consensus Plugin
  const policyGuard = new RejectToolPolicy(['delete_topic_tool', 'delete_account_tool']);
  const configuration = {
    plugins: [coreConsensusPlugin, coreAccountQueryPlugin],
    context: {
      mode: AgentMode.AUTONOMOUS,
      accountId: accountIdStr,
      hooks: [policyGuard],
    },
  };
  const discovery = ToolDiscovery.createFromConfiguration(configuration);
  const tools = discovery.getAllTools(configuration.context, configuration);
  const agentApi = new HederaAgentAPI(client, configuration.context, tools);

  const balRaw = await agentApi.run(GET_HBAR_BALANCE_QUERY_TOOL, { accountId: accountIdStr });
  console.log('[Hedera Agent Kit] Account Balance:', balRaw);

  // 1. Create HCS Audit Topic via Hedera Agent Kit
  let topicId = process.env.HEDERA_HCS_TOPIC_ID || '';
  if (!topicId) {
    console.log('[Hedera Agent Kit] Creating immutable HCS Audit Topic...');
    const topicResRaw = await agentApi.run(CREATE_TOPIC_TOOL, {
      topicMemo: 'AegisFleet DeFi Agent Immutable Audit & HCS-14 Flight Recorder',
      transactionMemo: 'AegisFleet Genesis Topic',
    });
    console.log('[Hedera Agent Kit] Topic response:', topicResRaw);
    const parsed = JSON.parse(topicResRaw);
    const tidObj = parsed?.raw?.topicId;
    topicId =
      (tidObj && typeof tidObj === 'object' && tidObj.num?.low != null
        ? `${tidObj.shard?.low ?? 0}.${tidObj.realm?.low ?? 0}.${tidObj.num.low}`
        : '') ||
      (String(parsed?.humanMessage || topicResRaw).match(/0\.0\.\d+/)?.[0] ?? '');
    if (!topicId) {
      throw new Error(`Could not parse created topicId from: ${topicResRaw}`);
    }
    console.log(`[Hedera] [OK] HCS Topic LIVE: ${topicId} -> https://hashscan.io/testnet/topic/${topicId}`);
  }

  // 2. Submit Genesis HCS-14 Agent Fleet Registration Message
  const genesisPayload = JSON.stringify({
    standard: 'HCS-14',
    event: 'FLEET_GENESIS',
    fleet: cfg.sepolia.parentDomain,
    timestamp: new Date().toISOString(),
    agents: [
      { ens: `sentinel.${cfg.sepolia.parentDomain}`, uaid: 'uaid:aid:hedera-testnet:aegisfleet-sentinel-01' },
      { ens: `oracle.${cfg.sepolia.parentDomain}`, uaid: 'uaid:aid:hedera-testnet:aegisfleet-oracle-02' },
      { ens: `executor.${cfg.sepolia.parentDomain}`, uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03' },
    ],
  });
  const msgRes = await agentApi.run(SUBMIT_TOPIC_MESSAGE_TOOL, {
    topicId,
    message: genesisPayload,
    transactionMemo: 'AegisFleet HCS-14 Genesis',
  });
  console.log('[Hedera Agent Kit] [OK] Genesis HCS message committed:', msgRes);

  // 3. Deploy HederaDeFiGuard.sol on Hedera Testnet EVM (Chain ID 296)
  const hexKey = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
  const evmAccount = privateKeyToAccount(hexKey);
  const publicClient = createPublicClient({
    chain: hederaTestnetChain,
    transport: http(cfg.hedera.rpcUrl),
  });
  const walletClient = createWalletClient({
    account: evmAccount,
    chain: hederaTestnetChain,
    transport: http(cfg.hedera.rpcUrl),
  });

  const guardArtifact = COMPILED_CONTRACTS.HederaDeFiGuard;
  console.log('[Hedera EVM] Deploying HederaDeFiGuard.sol...');
  const deployHash = await walletClient.deployContract({
    abi: guardArtifact.abi,
    bytecode: guardArtifact.bytecode,
    args: [
      evmAccount.address,
      topicId,
      150_000_000_000n, // 1,500 HBAR initial collateral (in tinybar)
      85_000_000_000n, // 850 HBAR debt (176.4% initial health factor)
      25_000_000_000n, // 250 HBAR max single hedge
      15_000_000_000n, // 150 HBAR human sign-off threshold
    ],
  });
  const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
  const guardAddr = deployReceipt.contractAddress!;
  console.log(`[Hedera EVM] [OK] HederaDeFiGuard LIVE at ${guardAddr} (tx=${deployHash})`);

  console.log('\nAdd to .env.local:');
  console.log(`HEDERA_HCS_TOPIC_ID=${topicId}`);
  console.log(`HEDERA_GUARD_CONTRACT_ADDRESS=${guardAddr}`);
  console.log(`HashScan Topic: https://hashscan.io/testnet/topic/${topicId}`);
  console.log(`HashScan Contract: https://hashscan.io/testnet/contract/${guardAddr}`);

  client.close();
}

main().catch((err) => {
  console.error('[Hedera deploy error]', err);
  process.exit(1);
});
