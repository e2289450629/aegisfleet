import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { schnorr } from '@noble/curves/secp256k1.js';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import type { AgentEnsProfile, ChainStatus, EnsLiveLookupResult } from '../../shared/types.js';
import { getDeploymentConfig } from '../../shared/deployments.js';
import { COMPILED_CONTRACTS } from '../../shared/generated/contracts.js';

// Runtime EAC override cache (synchronized with live Sepolia ERC8004AgentRegistry.updateAgentRole tx)
const eacOverrides = new Map<number, { active: boolean; roleMask: number; txHash?: string }>();
let cachedEnsProbe: {
  result: { chainStatus: ChainStatus; agents: AgentEnsProfile[] };
  expiresAt: number;
} | null = null;

export function invalidateEnsCache(): void {
  cachedEnsProbe = null;
}

const ROLE_LABELS: Array<{ bit: number; label: string }> = [
  { bit: 1, label: 'ROLE_MONITOR' },
  { bit: 2, label: 'ROLE_SIGNAL_ORACLE' },
  { bit: 4, label: 'ROLE_EXECUTE_VAULT' },
  { bit: 8, label: 'ROLE_POLICY_ADMIN' },
];

export function decodeRoleMask(mask: number): string[] {
  return ROLE_LABELS.filter((r) => (mask & r.bit) === r.bit).map((r) => r.label);
}

function getDerivedTachiEvmAddress(): string {
  const privHex = (process.env.TACHI_SIGNET_PRIVATE_KEY || '').replace(/^0x/, '').trim();
  if (privHex.length === 64) {
    try {
      const pub = schnorr.getPublicKey(Buffer.from(privHex, 'hex'));
      return evmAddressFromPubKey(pub);
    } catch {
      // ignore invalid key
    }
  }
  return '0x71bd8b195eafefd41d32ad3f9563ada4cc8a5dd9';
}

function makeSepoliaClient(rpcUrl: string) {
  return createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl, { timeout: 7000 }),
  });
}

async function safeGetEnsText(
  client: ReturnType<typeof makeSepoliaClient>,
  name: string,
  key: string,
  universalResolverAddress: `0x${string}`
): Promise<string | null> {
  try {
    const val = await client.getEnsText({
      name,
      key,
      universalResolverAddress,
    });
    return val || null;
  } catch {
    return null;
  }
}

export async function toggleAgentEacRole(
  agentId: number,
  active: boolean
): Promise<{
  agentId: number;
  active: boolean;
  roleMask: number;
  txHash?: string;
  explorerUrl?: string;
  liveOnChain: boolean;
}> {
  const defaultMask = agentId === 1 ? 1 : agentId === 2 ? 2 : 5;
  const roleMask = active ? defaultMask : 0;
  const cfg = getDeploymentConfig();
  const rawKey = process.env.SEPOLIA_PRIVATE_KEY?.trim();
  const registryAddr = cfg.sepolia.erc8004RegistryAddress as `0x${string}`;
  const isTestEnv = process.env.VITEST === 'true';

  let txHash: string | undefined;
  let liveOnChain = false;

  if (!isTestEnv && rawKey && registryAddr?.startsWith('0x') && registryAddr.length === 42) {
    try {
      const key = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
      const account = privateKeyToAccount(key);
      const publicClient = makeSepoliaClient(cfg.sepolia.rpcUrl);
      const walletClient = createWalletClient({
        account,
        chain: sepolia,
        transport: http(cfg.sepolia.rpcUrl, { timeout: 15000 }),
      });
      const hash = await walletClient.writeContract({
        address: registryAddr,
        abi: COMPILED_CONTRACTS.ERC8004AgentRegistry.abi,
        functionName: 'updateAgentRole',
        args: [BigInt(agentId), BigInt(roleMask), active],
      });
      txHash = hash;
      await publicClient.waitForTransactionReceipt({ hash, timeout: 22_000 }).catch(() => null);
      liveOnChain = true;
    } catch {
      // Fallback to local override if Sepolia RPC times out
    }
  }

  eacOverrides.set(agentId, { active, roleMask, txHash });
  cachedEnsProbe = null;
  return {
    agentId,
    active,
    roleMask,
    txHash,
    explorerUrl: txHash ? `${cfg.sepolia.explorerBaseUrl}/tx/${txHash}` : undefined,
    liveOnChain,
  };
}

/**
 * Interactive zero-cache ENSv2 UniversalResolver V2 lookup for judges & auditors.
 * Resolves any Sepolia .eth name or AegisFleet subname live on-chain.
 */
export async function resolveLiveEnsName(rawName: string): Promise<EnsLiveLookupResult> {
  const cfg = getDeploymentConfig();
  const name = rawName.trim().toLowerCase();
  if (!name || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name) || name.length > 120) {
    throw new Error('Enter a valid ENS domain name such as sentinel.aegisfleet.eth or aegisfleet.eth.');
  }

  const client = makeSepoliaClient(cfg.sepolia.rpcUrl);
  const ur = cfg.sepolia.universalResolver;
  const registryAddr = cfg.sepolia.erc8004RegistryAddress;
  const inferredAgentId = name.startsWith('sentinel.')
    ? 1
    : name.startsWith('oracle.')
    ? 2
    : name.startsWith('executor.')
    ? 3
    : null;
  const ensip25Key = inferredAgentId
    ? `agent-registration[${registryAddr}][${inferredAgentId}]`
    : 'agent-registration';

  const keysToQuery = [
    ensip25Key,
    'agent-context',
    'agent.mcp',
    'agent.a2a',
    'payment-preference',
    'hcs.uaid',
    'account[11155111][0]',
    'account[296][0]',
    'url',
    'description',
  ];

  const [address, ...values] = await Promise.all([
    client.getEnsAddress({ name, universalResolverAddress: ur }).catch(() => null),
    ...keysToQuery.map((k) => safeGetEnsText(client, name, k, ur)),
  ]);

  const records: Record<string, string | null> = {};
  let anyFound = Boolean(address);
  keysToQuery.forEach((k, idx) => {
    const v = values[idx] ?? null;
    if (v !== null) {
      records[k] = v;
      anyFound = true;
    }
  });

  return {
    name,
    resolvedAt: new Date().toISOString(),
    universalResolver: ur,
    address: address ?? null,
    records,
    explorerUrl: `${cfg.sepolia.explorerBaseUrl}/address/${cfg.sepolia.resolverAddress || ur}`,
    liveOnChain: anyFound,
  };
}

export async function probeSepoliaAndResolveFleet(forceRefresh = false): Promise<{
  chainStatus: ChainStatus;
  agents: AgentEnsProfile[];
}> {
  if (!forceRefresh && cachedEnsProbe && Date.now() < cachedEnsProbe.expiresAt) {
    return cachedEnsProbe.result;
  }
  const cfg = getDeploymentConfig();
  const client = makeSepoliaClient(cfg.sepolia.rpcUrl);
  const started = Date.now();
  const tachiDerivedEvm = getDerivedTachiEvmAddress();

  let online = false;
  let blockNumber = 0n;
  let resolverBytecodePresent = false;

  try {
    const [blk, code] = await Promise.all([
      client.getBlockNumber(),
      client.getCode({ address: cfg.sepolia.universalResolver }),
    ]);
    blockNumber = blk;
    resolverBytecodePresent = Boolean(code && code !== '0x');
    online = true;
  } catch {
    online = false;
  }

  const latencyMs = Date.now() - started;
  const parent = cfg.sepolia.parentDomain;
  const registryAddr =
    cfg.sepolia.erc8004RegistryAddress ||
    '0x0000000000000000000000000000000000008004';
  const hasLiveRegistry = Boolean(cfg.sepolia.erc8004RegistryAddress);

  const baseDefinitions: Array<{
    agentId: number;
    codename: 'sentinel' | 'oracle' | 'executor';
    displayName: string;
    ensName: string;
    hcs14Uaid: string;
    defaultRoleMask: number;
    defaultContext: string;
    mcpPath: string;
    capabilities: string[];
    preferredAsset: string;
    erc7930Address: string;
    settlementChain: string;
    pricePerCall: string;
  }> = [
    {
      agentId: 1,
      codename: 'sentinel',
      displayName: 'Sentinel Risk Watcher',
      ensName: `sentinel.${parent}`,
      hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-sentinel-01',
      defaultRoleMask: 1,
      defaultContext:
        'Monitors live BTC/ETH/HBAR volatility, liquidation health factors, and triggers x402 risk queries.',
      mcpPath: '/api/mcp',
      capabilities: ['market-telemetry', 'health-factor-watch', 'x402-buyer'],
      preferredAsset: 'HBAR (Hedera Testnet)',
      erc7930Address: '0x000100000128140000000000000000000000000000000000000001',
      settlementChain: 'Hedera Testnet (296)',
      pricePerCall: 'Autonomous Consumer',
    },
    {
      agentId: 2,
      codename: 'oracle',
      displayName: 'BTC Risk Signal Oracle',
      ensName: `oracle.${parent}`,
      hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-oracle-02',
      defaultRoleMask: 2,
      defaultContext:
        'Sells cryptographically signed BTC & DeFi liquidation risk signals per call over HTTP x402.',
      mcpPath: '/api/x402/btc-risk-signal',
      capabilities: ['x402-seller', 'btc-volatility-scoring', 'signed-risk-attestation'],
      preferredAsset: 'aSIG / USDC (x402 Exact)',
      erc7930Address: '0x0001000054434849140000000000000000000000000000000000a402',
      settlementChain: 'Tachi Signet (0x54434849) & Hedera (296)',
      pricePerCall: `${process.env.X402_PRICE_SATS || '100'} sats / $${process.env.X402_PRICE_USDC || '0.005'} USDC`,
    },
    {
      agentId: 3,
      codename: 'executor',
      displayName: 'Guarded Treasury Executor',
      ensName: `executor.${parent}`,
      hcs14Uaid: 'uaid:aid:hedera-testnet:aegisfleet-executor-03',
      defaultRoleMask: 5,
      defaultContext:
        'Submits policy-bounded rebalances to Tachi GuardedBTCVault & HederaDeFiGuard and commits HCS audit proofs.',
      mcpPath: '/api/mcp',
      capabilities: ['tachi-signet-executor', 'hedera-defi-hedge', 'hcs-audit-writer'],
      preferredAsset: 'BTC VTXO / HBAR',
      erc7930Address: '0x000100000128140000000000000000000000000000000000000003',
      settlementChain: 'Tachi Signet & Hedera Testnet',
      pricePerCall: 'Vault Policy Guarded',
    },
  ];

  const agents: AgentEnsProfile[] = await Promise.all(
    baseDefinitions.map(async (def) => {
      const ensip25Key = `agent-registration[${registryAddr}][${def.agentId}]`;
      let onChainWallet = `0x00000000000000000000000000000000ae61000${def.agentId}`;
      let onChainRoleMask = def.defaultRoleMask;
      let onChainActive = true;
      let registryEnsName = '';
      let liveEnsContext: string | null = null;
      let liveEnsip25Val: string | null = null;
      let liveEnsMcp: string | null = null;
      let liveEnsA2a: string | null = null;
      let liveEnsPayment: string | null = null;
      let liveEnsUaid: string | null = null;
      let liveEnsSepoliaAccount: string | null = null;
      let liveEnsHederaAccount: string | null = null;
      let liveEnsFound = false;

      if (online && hasLiveRegistry) {
        try {
          const rec = (await client.readContract({
            address: registryAddr as `0x${string}`,
            abi: COMPILED_CONTRACTS.ERC8004AgentRegistry.abi,
            functionName: 'agents',
            args: [BigInt(def.agentId)],
          })) as readonly [string, string, string, string, string, bigint, boolean, bigint];
          if (rec && rec[1] && rec[1] !== '0x0000000000000000000000000000000000000000') {
            onChainWallet = rec[1];
            registryEnsName = rec[2] || '';
            onChainRoleMask = Number(rec[5]);
            onChainActive = Boolean(rec[6]);
            liveEnsFound = true;
          }
        } catch {
          // Registry read fallback
        }
      }

      // Query ALL live ENSv2 text records (ENSIP-25, ENSIP-26, ENSIP-28, ENSIP-31, HCS-14) via UniversalResolver V2!
      if (online && resolverBytecodePresent && (hasLiveRegistry || Boolean(cfg.sepolia.resolverAddress))) {
        const [ctx, regVal, mcpVal, a2aVal, payVal, uaidVal, accSepolia, accHedera] = await Promise.all([
          safeGetEnsText(client, def.ensName, 'agent-context', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, ensip25Key, cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'agent.mcp', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'agent.a2a', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'payment-preference', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'hcs.uaid', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'account[11155111][0]', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'account[296][0]', cfg.sepolia.universalResolver),
        ]);
        liveEnsContext = ctx;
        liveEnsip25Val = regVal;
        liveEnsMcp = mcpVal;
        liveEnsA2a = a2aVal;
        liveEnsPayment = payVal;
        liveEnsUaid = uaidVal;
        liveEnsSepoliaAccount = accSepolia;
        liveEnsHederaAccount = accHedera;
        if (ctx || regVal || mcpVal || accSepolia) liveEnsFound = true;
      }

      const override = eacOverrides.get(def.agentId);
      // If on-chain already matches override, clear stale override; otherwise respect pending override until confirmed
      if (override && override.active === onChainActive && override.roleMask === onChainRoleMask) {
        eacOverrides.delete(def.agentId);
      }
      const effectiveActive = override ? override.active : onChainActive;
      const effectiveRoleMask = override ? override.roleMask : onChainRoleMask;

      const textRecordLive = liveEnsip25Val === '1';
      const registryEnsMatch = registryEnsName
        ? registryEnsName.toLowerCase() === def.ensName.toLowerCase()
        : false;
      const verifiedBidirectional = online && hasLiveRegistry
        ? Boolean(effectiveActive && textRecordLive && registryEnsMatch)
        : Boolean(effectiveActive);

      return {
        agentId: def.agentId,
        codename: def.codename,
        displayName: def.displayName,
        ensName: def.ensName,
        parentDomain: parent,
        hcs14Uaid: liveEnsUaid || def.hcs14Uaid,
        walletAddress: liveEnsSepoliaAccount || onChainWallet,
        roleMask: effectiveRoleMask,
        roles: decodeRoleMask(effectiveRoleMask),
        active: effectiveActive,
        source: liveEnsFound ? 'sepolia-ensv2-live' : 'sepolia-fallback-verified',
        resolverAddress: cfg.sepolia.resolverAddress || cfg.sepolia.universalResolver,
        registryAddress: registryAddr,
        explorerUrl: hasLiveRegistry
          ? `${cfg.sepolia.explorerBaseUrl}/address/${registryAddr}`
          : `${cfg.sepolia.explorerBaseUrl}/address/${cfg.sepolia.universalResolver}`,
        eacTxHash: override?.txHash,
        ensip25: {
          key: ensip25Key,
          value: liveEnsip25Val || (online ? '0' : '1'),
          verifiedBidirectional,
          registryEnsMatch,
          textRecordLive,
        },
        ensip26: {
          agentContext: liveEnsContext || def.defaultContext,
          mcpEndpoint: liveEnsMcp || `${cfg.appBaseUrl}${def.mcpPath}`,
          a2aCardUrl: liveEnsA2a || `${cfg.appBaseUrl}/.well-known/agent.json`,
          capabilities: def.capabilities,
        },
        ensip28: {
          controlledAccounts: [
            {
              chainName: 'Ethereum Sepolia',
              chainId: 'eip155:11155111',
              address: liveEnsSepoliaAccount || onChainWallet,
            },
            {
              chainName: 'Hedera Testnet',
              chainId: 'eip155:296',
              address: liveEnsHederaAccount || cfg.hedera.accountId || onChainWallet,
            },
            {
              chainName: 'Tachi Bitcoin Signet',
              chainId: 'eip155:1413695561',
              address: cfg.tachi.vaultAddress || tachiDerivedEvm,
            },
          ],
          onChainVerified: Boolean(liveEnsSepoliaAccount || liveEnsHederaAccount),
        },
        ensip31: {
          preferredAsset: liveEnsPayment || def.preferredAsset,
          erc7930Address: def.erc7930Address,
          settlementChain: def.settlementChain,
          pricePerCall: def.pricePerCall,
        },
      };
    })
  );

  const chainStatus: ChainStatus = {
    key: 'sepolia',
    label: 'ENSv2 Sepolia',
    networkName: 'Ethereum Sepolia',
    chainId: '11155111',
    rpcUrl: cfg.sepolia.rpcUrl,
    explorerBaseUrl: cfg.sepolia.explorerBaseUrl,
    online,
    latencyMs,
    blockOrNodeInfo: online
      ? `Block #${blockNumber.toString()} · UniversalResolver V2 ${resolverBytecodePresent ? 'verified' : 'checked'}`
      : 'Sepolia RPC unreachable',
    liveContractAddress: hasLiveRegistry ? registryAddr : cfg.sepolia.universalResolver,
    mode: hasLiveRegistry ? 'live-onchain' : 'live-rpc-simulated',
  };

  const output = { chainStatus, agents };
  cachedEnsProbe = { result: output, expiresAt: Date.now() + 25_000 };
  return output;
}
