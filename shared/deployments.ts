/**
 * Canonical testnet deployment coordinates & public explorer URLs.
 * Live contract addresses & topic IDs are populated automatically from environment
 * variables (or committed after testnet deployment in public deployments.json).
 */

export interface DeploymentConfig {
  appBaseUrl: string;
  tachi: {
    rpcUrl: string;
    explorerBaseUrl: string;
    chainIdHex: string;
    chainIdDecimal: number;
    vaultAddress: string;
    signalTokenAddress: string;
    officialCounterAddress: string;
    whitelistedHedgeTarget: string;
    rogueAttackTarget: string;
  };
  sepolia: {
    rpcUrl: string;
    explorerBaseUrl: string;
    chainId: number;
    universalResolver: `0x${string}`;
    parentDomain: string;
    erc8004RegistryAddress: string;
    resolverAddress: string;
    subregistryAddress: string;
  };
  hedera: {
    network: 'testnet';
    rpcUrl: string;
    mirrorUrl: string;
    explorerBaseUrl: string;
    chainId: number;
    accountId: string;
    hcsTopicId: string;
    guardContractAddress: string;
  };
}

export const DEFAULT_WHITELISTED_HEDGE_TARGET =
  '0x100000000000000000000000000000000000ae61' as const;
export const DEFAULT_ROGUE_UNWHITELISTED_TARGET =
  '0xdead00000000000000000000000000000000beef' as const;

export function getDeploymentConfig(env: Record<string, string | undefined> = process.env): DeploymentConfig {
  const clean = (val: string | undefined, fallback = '') => (val || fallback).trim();
  const appBaseUrl = clean(env.APP_BASE_URL, 'https://aegisfleet.vercel.app').replace(/\/$/, '');
  return {
    appBaseUrl,
    tachi: {
      rpcUrl: clean(env.TACHI_RPC_URL, 'https://rpc-signet.tachibtc.com'),
      explorerBaseUrl: 'https://signet.tachibtcscan.com',
      chainIdHex: '0x54434849',
      chainIdDecimal: 1413695561,
      vaultAddress: clean(
        env.TACHI_VAULT_ADDRESS,
        '0x2a02960d7f7e0ce0085741ee6db8b8c1e9bb7290'
      ),
      signalTokenAddress: clean(
        env.TACHI_SIGNAL_TOKEN_ADDRESS,
        '0xa1e8b3e604738419c929bfce732ce94d3193c935'
      ),
      officialCounterAddress: '0x44569176fb95c275d3f7334327f12c9c795fe850',
      whitelistedHedgeTarget: clean(env.TACHI_HEDGE_TARGET, DEFAULT_WHITELISTED_HEDGE_TARGET),
      rogueAttackTarget: DEFAULT_ROGUE_UNWHITELISTED_TARGET,
    },
    sepolia: {
      rpcUrl: clean(env.SEPOLIA_RPC_URL, 'https://ethereum-sepolia-rpc.publicnode.com'),
      explorerBaseUrl: 'https://sepolia.etherscan.io',
      chainId: 11155111,
      universalResolver: clean(
        env.ENS_UNIVERSAL_RESOLVER,
        '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe'
      ) as `0x${string}`,
      parentDomain: clean(env.ENS_PARENT_NAME, 'aegisfleet.eth'),
      erc8004RegistryAddress: clean(
        env.ERC8004_REGISTRY_ADDRESS,
        '0x18f6d30429a34efb871f18ccd57af47d7092cd21'
      ),
      resolverAddress: clean(
        env.ENS_RESOLVER_ADDRESS,
        '0x0C724a5f7FFDC0F43e9C92162007bb0fe671495D'
      ),
      subregistryAddress: clean(
        env.ENS_SUBREGISTRY_ADDRESS,
        '0x8dd9E9915007997b7A6F211e3556712fcF939db6'
      ),
    },
    hedera: {
      network: 'testnet',
      rpcUrl: clean(env.HEDERA_RPC_URL, 'https://testnet.hashio.io/api'),
      mirrorUrl: clean(env.HEDERA_MIRROR_URL, 'https://testnet.mirrornode.hedera.com'),
      explorerBaseUrl: 'https://hashscan.io/testnet',
      chainId: 296,
      accountId: clean(env.HEDERA_ACCOUNT_ID, '0.0.11655453'),
      hcsTopicId: clean(env.HEDERA_HCS_TOPIC_ID, '0.0.11738908'),
      guardContractAddress: clean(
        env.HEDERA_GUARD_CONTRACT_ADDRESS,
        '0x557489f77d9c274f3504bd9f17bf364df75fe2a2'
      ),
    },
  };
}
