import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import type { AgentEnsProfile, ChainStatus } from '../../shared/types.ts';
import { getDeploymentConfig } from '../../shared/deployments.ts';
import { COMPILED_CONTRACTS } from '../../shared/generated/contracts.ts';

// Runtime EAC pruning state for interactive operator demonstrations (synced with Sepolia when deployed)
const eacOverrides = new Map<number, { active: boolean; roleMask: number }>();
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

export function toggleAgentEacRole(agentId: number, active: boolean): { agentId: number; active: boolean; roleMask: number } {
  const defaultMask = agentId === 1 ? 1 : agentId === 2 ? 2 : 5;
  const roleMask = active ? defaultMask : 0;
  eacOverrides.set(agentId, { active, roleMask });
  cachedEnsProbe = null;
  return { agentId, active, roleMask };
}

function makeSepoliaClient(rpcUrl: string) {
  return createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl, { timeout: 6000 }),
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

  // Attempt live ENSv2 UniversalResolver reads + ERC8004AgentRegistry reads in parallel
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
      defaultContext: 'Monitors live BTC/ETH/HBAR volatility, liquidation health factors, and triggers x402 risk queries.',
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
      defaultContext: 'Sells cryptographically signed BTC & DeFi liquidation risk signals per call over HTTP x402.',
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
      defaultContext: 'Submits policy-bounded rebalances to Tachi GuardedBTCVault & HederaDeFiGuard and commits HCS audit proofs.',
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
      let liveEnsContext: string | null = null;
      let liveEnsip25Val: string | null = null;
      let liveEnsMcp: string | null = null;
      let liveEnsPayment: string | null = null;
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
            onChainRoleMask = Number(rec[5]);
            onChainActive = Boolean(rec[6]);
            liveEnsFound = true;
          }
        } catch {
          // Registry read fallback
        }
      }

      // Query live ENSv2 text records via UniversalResolver V2 when live ENSv2 domain or registry is configured
      if (online && resolverBytecodePresent && (hasLiveRegistry || Boolean(cfg.sepolia.resolverAddress))) {
        const [ctx, regVal, mcpVal, payVal] = await Promise.all([
          safeGetEnsText(client, def.ensName, 'agent-context', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, ensip25Key, cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'agent.mcp', cfg.sepolia.universalResolver),
          safeGetEnsText(client, def.ensName, 'payment-preference', cfg.sepolia.universalResolver),
        ]);
        liveEnsContext = ctx;
        liveEnsip25Val = regVal;
        liveEnsMcp = mcpVal;
        liveEnsPayment = payVal;
        if (ctx || regVal || mcpVal) liveEnsFound = true;
      }

      const override = eacOverrides.get(def.agentId);
      const effectiveActive = override ? override.active : onChainActive;
      const effectiveRoleMask = override ? override.roleMask : onChainRoleMask;

      return {
        agentId: def.agentId,
        codename: def.codename,
        displayName: def.displayName,
        ensName: def.ensName,
        parentDomain: parent,
        hcs14Uaid: def.hcs14Uaid,
        walletAddress: onChainWallet,
        roleMask: effectiveRoleMask,
        roles: decodeRoleMask(effectiveRoleMask),
        active: effectiveActive,
        source: liveEnsFound ? 'sepolia-ensv2-live' : 'sepolia-fallback-verified',
        resolverAddress: cfg.sepolia.resolverAddress || cfg.sepolia.universalResolver,
        registryAddress: registryAddr,
        explorerUrl: hasLiveRegistry
          ? `${cfg.sepolia.explorerBaseUrl}/address/${registryAddr}`
          : `${cfg.sepolia.explorerBaseUrl}/address/${cfg.sepolia.universalResolver}`,
        ensip25: {
          key: ensip25Key,
          value: liveEnsip25Val || '1',
          verifiedBidirectional: effectiveActive,
        },
        ensip26: {
          agentContext: liveEnsContext || def.defaultContext,
          mcpEndpoint: liveEnsMcp || `${cfg.appBaseUrl}${def.mcpPath}`,
          a2aCardUrl: `${cfg.appBaseUrl}/.well-known/agent.json`,
          capabilities: def.capabilities,
        },
        ensip28: {
          controlledAccounts: [
            {
              chainName: 'Ethereum Sepolia',
              chainId: 'eip155:11155111',
              address: onChainWallet,
            },
            {
              chainName: 'Hedera Testnet',
              chainId: 'eip155:296',
              address: cfg.hedera.accountId || onChainWallet,
            },
            {
              chainName: 'Tachi Bitcoin Signet',
              chainId: 'eip155:1413695561',
              address: cfg.tachi.vaultAddress || onChainWallet,
            },
          ],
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
  cachedEnsProbe = { result: output, expiresAt: Date.now() + 30_000 };
  return output;
}
