export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isOkxWallet?: boolean;
  isOKExWallet?: boolean;
  isMetaMask?: boolean;
  isBinance?: boolean;
  isRabby?: boolean;
  isBybit?: boolean;
  providers?: Eip1193Provider[];
}

export interface DetectedWallet {
  id: string;
  name: string;
  rdns: string;
  icon: string;
  isOkx: boolean;
  isBinance: boolean;
  provider: Eip1193Provider;
}

interface Eip6963AnnounceEvent extends Event {
  detail?: {
    info?: {
      uuid?: string;
      name?: string;
      icon?: string;
      rdns?: string;
    };
    provider?: Eip1193Provider;
  };
}

declare global {
  interface Window {
    okxwallet?: Eip1193Provider;
    ethereum?: Eip1193Provider;
  }
}

export const INSTALLABLE_WALLETS = [
  {
    id: 'okx',
    name: 'OKX Wallet',
    tagline: 'Recommended multi-chain & Sepolia support',
    url: 'https://www.okx.com/web3',
  },
  {
    id: 'metamask',
    name: 'MetaMask',
    tagline: 'Standard EVM & Hedera EVM wallet',
    url: 'https://metamask.io/download/',
  },
  {
    id: 'rabby',
    name: 'Rabby Wallet',
    tagline: 'Pre-sign simulation & multi-chain safety',
    url: 'https://rabby.io/',
  },
] as const;

export const WALLET_ICONS: Record<string, string> = {
  okx:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#14171A"/><rect x="6" y="6" width="6" height="6" fill="#fff"/><rect x="20" y="6" width="6" height="6" fill="#fff"/><rect x="13" y="13" width="6" height="6" fill="#fff"/><rect x="6" y="20" width="6" height="6" fill="#fff"/><rect x="20" y="20" width="6" height="6" fill="#fff"/></svg>`
    ),
  metamask:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#FFF4E8"/><polygon points="7,7 14,13 12,18 7,15" fill="#E2761B"/><polygon points="25,7 18,13 20,18 25,15" fill="#E2761B"/><polygon points="12,18 20,18 22,24 16,26 10,24" fill="#F6851B"/><polygon points="14,13 18,13 20,18 12,18" fill="#CD6116"/></svg>`
    ),
  rabby:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#6F83FF"/><ellipse cx="13" cy="11.5" rx="2.3" ry="5.3" transform="rotate(-14 13 11.5)" fill="#fff"/><ellipse cx="19" cy="11.5" rx="2.3" ry="5.3" transform="rotate(14 19 11.5)" fill="#fff"/><circle cx="16" cy="19.5" r="5.8" fill="#fff"/><circle cx="14.2" cy="18.8" r="1.1" fill="#2E3EA6"/><circle cx="17.8" cy="18.8" r="1.1" fill="#2E3EA6"/></svg>`
    ),
  bybit:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#17191F"/><rect x="8" y="9" width="4" height="14" rx="1.5" fill="#F7A600"/><rect x="14" y="13" width="4" height="10" rx="1.5" fill="#fff"/><rect x="20" y="9" width="4" height="14" rx="1.5" fill="#F7A600"/></svg>`
    ),
  generic:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0D5C48"/><rect x="7" y="10" width="18" height="12" rx="3" fill="none" stroke="#F7F6F2" stroke-width="2"/><circle cx="20.5" cy="16" r="1.6" fill="#FDE68A"/></svg>`
    ),
};

function resolveFallbackIcon(name: string, rdns: string, isOkx: boolean): string {
  if (isOkx) return WALLET_ICONS.okx;
  const key = `${name} ${rdns}`.toLowerCase();
  if (key.includes('metamask')) return WALLET_ICONS.metamask;
  if (key.includes('rabby')) return WALLET_ICONS.rabby;
  if (key.includes('bybit')) return WALLET_ICONS.bybit;
  return WALLET_ICONS.generic;
}

const announcedMap = new Map<string, DetectedWallet>();
let discoveryInitialized = false;

function classifyWallet(name: string, rdns: string, provider: Eip1193Provider) {
  const lower = `${name} ${rdns}`.toLowerCase();
  const isOkx = Boolean(provider.isOkxWallet || provider.isOKExWallet) || lower.includes('okx') || lower.includes('okex');
  const isBinance = Boolean(provider.isBinance) || lower.includes('binance');
  return { isOkx, isBinance };
}

export function initWalletDiscovery(): void {
  if (typeof window === 'undefined') return;
  if (!discoveryInitialized) {
    discoveryInitialized = true;
    window.addEventListener('eip6963:announceProvider', (ev: Event) => {
      const detail = (ev as Eip6963AnnounceEvent).detail;
      if (!detail?.provider || !detail.info) return;
      const rdns = detail.info.rdns ?? detail.info.uuid ?? 'injected';
      const name = detail.info.name ?? 'Browser Wallet';
      const { isOkx, isBinance } = classifyWallet(name, rdns, detail.provider);
      const rawIcon = detail.info.icon;
      const safeIcon =
        rawIcon &&
        (/^data:image\/(svg\+xml|png|webp|jpeg|gif)[;,]/i.test(rawIcon) ||
          rawIcon.startsWith('https://'))
          ? rawIcon
          : resolveFallbackIcon(name, rdns, isOkx);

      announcedMap.set(rdns, {
        id: rdns,
        name,
        rdns,
        icon: safeIcon,
        isOkx,
        isBinance,
        provider: detail.provider,
      });
    });
  }
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function getAvailableWallets(): DetectedWallet[] {
  initWalletDiscovery();
  const list: DetectedWallet[] = Array.from(announcedMap.values());
  const seenProviders = new Set<Eip1193Provider>(list.map((w) => w.provider));

  if (typeof window !== 'undefined' && window.okxwallet && !seenProviders.has(window.okxwallet)) {
    seenProviders.add(window.okxwallet);
    list.push({
      id: 'com.okex.wallet.direct',
      name: 'OKX Wallet',
      rdns: 'com.okex.wallet',
      icon: WALLET_ICONS.okx,
      isOkx: true,
      isBinance: false,
      provider: window.okxwallet,
    });
  }

  const eth = typeof window !== 'undefined' ? window.ethereum : undefined;
  if (eth) {
    const candidates = Array.isArray(eth.providers) && eth.providers.length > 0 ? eth.providers : [eth];
    for (const p of candidates) {
      if (seenProviders.has(p)) continue;
      seenProviders.add(p);
      const isOkx = Boolean(p.isOkxWallet || p.isOKExWallet);
      const isBinance = Boolean(p.isBinance);
      const isBybit = Boolean(p.isBybit);
      const isRabby = Boolean(p.isRabby);
      const isMetaMask = Boolean(p.isMetaMask) && !isOkx && !isBinance && !isBybit && !isRabby;
      const name = isOkx
        ? 'OKX Wallet'
        : isRabby
        ? 'Rabby Wallet'
        : isMetaMask
        ? 'MetaMask'
        : isBybit
        ? 'Bybit Wallet'
        : isBinance
        ? 'Binance Wallet'
        : 'Browser Wallet';
      const rdns = isOkx
        ? 'com.okex.wallet.legacy'
        : isRabby
        ? 'io.rabby.legacy'
        : isMetaMask
        ? 'io.metamask.legacy'
        : isBybit
        ? 'com.bybit.wallet.legacy'
        : isBinance
        ? 'com.binance.wallet.legacy'
        : `injected.${list.length}`;
      list.push({
        id: rdns,
        name,
        rdns,
        icon: resolveFallbackIcon(name, rdns, isOkx),
        isOkx,
        isBinance,
        provider: p,
      });
    }
  }

  list.sort((a, b) => {
    const rank = (w: DetectedWallet) => {
      if (w.isOkx) return 0;
      if (w.isBinance) return 99;
      if (w.name.toLowerCase().includes('metamask')) return 1;
      if (w.name.toLowerCase().includes('rabby')) return 2;
      if (w.name.toLowerCase().includes('bybit')) return 3;
      return 4;
    };
    return rank(a) - rank(b);
  });

  const deduped: DetectedWallet[] = [];
  const seenNames = new Set<string>();
  for (const w of list) {
    const k = w.name.toLowerCase();
    if (seenNames.has(k)) continue;
    seenNames.add(k);
    deduped.push(w);
  }
  return deduped;
}

export async function requestWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 20000,
  timeoutMessage = 'Wallet extension did not respond in time. Please check your extension popup.'
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

export async function connectWalletDirect(wallet: DetectedWallet): Promise<{
  address: string;
  chainIdHex: string;
}> {
  const accounts = (await requestWithTimeout(
    wallet.provider.request({ method: 'eth_requestAccounts' })
  )) as string[];
  if (!Array.isArray(accounts) || !accounts[0]) {
    throw new Error('No account returned by wallet.');
  }
  const chainIdHex = String(
    (await requestWithTimeout(
      wallet.provider.request({ method: 'eth_chainId' }),
      8000
    ).catch(() => '0xaa36a7')) || '0xaa36a7'
  );
  return { address: accounts[0], chainIdHex };
}

export function formatShortAddress(addr: string): string {
  if (!addr || addr.length < 12) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function chainLabelFromHex(chainIdHex: string): string {
  const normalized = chainIdHex.toLowerCase();
  if (normalized === '0xaa36a7') return 'Sepolia';
  if (normalized === '0x128') return 'Hedera Testnet';
  if (normalized === '0x54434849') return 'Tachi Signet';
  if (normalized === '0x1') return 'Ethereum';
  if (normalized === '0x2105') return 'Base';
  return `Chain ${parseInt(normalized, 16) || normalized}`;
}

/**
 * Signs a zero-gas EIP-712 operator co-sign authorization directly with the connected EIP-6963 wallet.
 */
export async function signOperatorCoSignTypedData(params: {
  wallet: DetectedWallet;
  address: string;
  chainIdHex: string;
  approvalId: string;
  actionHash: string;
  decision: 'approve' | 'reject';
  amountSats: number;
  amountHbar: number;
}): Promise<{ walletAddress: `0x${string}`; signature: `0x${string}`; chainId: number }> {
  const parsedChainId = Number.parseInt(params.chainIdHex, 16);
  const chainId = Number.isFinite(parsedChainId) && parsedChainId > 0 ? parsedChainId : 11155111;

  const typedData = {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
      ],
      AegisOperatorCoSign: [
        { name: 'approvalId', type: 'string' },
        { name: 'actionHash', type: 'bytes32' },
        { name: 'decision', type: 'string' },
        { name: 'amountSats', type: 'uint256' },
        { name: 'amountHbar', type: 'uint256' },
      ],
    },
    primaryType: 'AegisOperatorCoSign',
    domain: {
      name: 'AegisFleet Operator Co-Sign',
      version: '1',
      chainId,
    },
    message: {
      approvalId: params.approvalId,
      actionHash: params.actionHash,
      decision: params.decision,
      amountSats: String(params.amountSats),
      amountHbar: String(params.amountHbar),
    },
  };

  const signature = (await requestWithTimeout(
    params.wallet.provider.request({
      method: 'eth_signTypedData_v4',
      params: [params.address, JSON.stringify(typedData)],
    }),
    25000,
    'Wallet EIP-712 co-sign popup timed out or was dismissed.'
  )) as `0x${string}`;

  return {
    walletAddress: params.address as `0x${string}`,
    signature,
    chainId,
  };
}
