import type { MarketTelemetry } from '../../shared/types.js';

let cachedTelemetry: { data: MarketTelemetry; expiresAt: number } | null = null;

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'AegisFleet-Sentinel/1.0' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface CoinGeckoPriceResp {
  bitcoin?: { usd?: number; usd_24h_change?: number };
  ethereum?: { usd?: number; usd_24h_change?: number };
  'hedera-hashgraph'?: { usd?: number; usd_24h_change?: number };
}

interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
}

interface CryptoCompareNewsResp {
  Data?: Array<{ title?: string; source?: string }>;
}

function classifyHeadlineImpact(title: string): 'bullish' | 'neutral' | 'caution' {
  const lower = title.toLowerCase();
  if (
    /liquidat|hack|exploit|drop|crash|outflow|sec|tariff|volatility|selloff|warning|dip/.test(lower)
  ) {
    return 'caution';
  }
  if (/inflow|etf|surge|rally|adoption|approval|upgrade|record|growth/.test(lower)) {
    return 'bullish';
  }
  return 'neutral';
}

export async function fetchLiveMarketTelemetry(): Promise<MarketTelemetry> {
  const now = Date.now();
  if (cachedTelemetry && now < cachedTelemetry.expiresAt) {
    return cachedTelemetry.data;
  }

  // Query live public feeds in parallel (CoinGecko + Binance fallback + live crypto news)
  const [cg, binance, news] = await Promise.all([
    fetchJsonWithTimeout<CoinGeckoPriceResp>(
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,hedera-hashgraph&vs_currencies=usd&include_24hr_change=true'
    ),
    fetchJsonWithTimeout<BinanceTicker[]>(
      'https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22,%22ETHUSDT%22,%22HBARUSDT%22%5D'
    ),
    fetchJsonWithTimeout<CryptoCompareNewsResp>(
      'https://min-api.cryptocompare.com/data/v2/news/?lang=EN&categories=BTC,ETH,Trading'
    ),
  ]);

  let btcUsd = cg?.bitcoin?.usd ?? 0;
  let btcChange = cg?.bitcoin?.usd_24h_change ?? 0;
  let ethUsd = cg?.ethereum?.usd ?? 0;
  let ethChange = cg?.ethereum?.usd_24h_change ?? 0;
  let hbarUsd = cg?.['hedera-hashgraph']?.usd ?? 0;
  let hbarChange = cg?.['hedera-hashgraph']?.usd_24h_change ?? 0;
  let source = 'CoinGecko Live Spot';

  if ((!btcUsd || !hbarUsd) && Array.isArray(binance)) {
    const map = new Map(binance.map((t) => [t.symbol, t]));
    const b = map.get('BTCUSDT');
    const e = map.get('ETHUSDT');
    const h = map.get('HBARUSDT');
    if (b) {
      btcUsd = Number(b.lastPrice);
      btcChange = Number(b.priceChangePercent);
    }
    if (e) {
      ethUsd = Number(e.lastPrice);
      ethChange = Number(e.priceChangePercent);
    }
    if (h) {
      hbarUsd = Number(h.lastPrice);
      hbarChange = Number(h.priceChangePercent);
    }
    source = 'Binance Live 24h Ticker';
  }

  // Only if all external internet feeds are unreachable (e.g., offline unit test sandbox)
  if (!btcUsd) {
    btcUsd = 96420;
    btcChange = -1.85;
    ethUsd = 3620;
    ethChange = -1.42;
    hbarUsd = 0.284;
    hbarChange = 2.15;
    source = 'Offline Sandbox Reference';
  }

  const avgAbsMove = (Math.abs(btcChange) * 0.55 + Math.abs(ethChange) * 0.25 + Math.abs(hbarChange) * 0.2);
  const volatilityIndex = Math.min(98, Math.max(12, Math.round(22 + avgAbsMove * 10.5)));
  const riskRegime: MarketTelemetry['riskRegime'] =
    volatilityIndex >= 68 || btcChange <= -4.5
      ? 'STRESS'
      : volatilityIndex >= 42 || btcChange <= -2.0
      ? 'ELEVATED'
      : 'CALM';

  const rawHeadlines = (news?.Data ?? [])
    .filter((item) => Boolean(item.title))
    .slice(0, 3)
    .map((item) => ({
      title: String(item.title),
      source: String(item.source || 'Market Wire'),
      impact: classifyHeadlineImpact(String(item.title)),
    }));

  const headlines =
    rawHeadlines.length > 0
      ? rawHeadlines
      : [
          {
            title: `BTC 24h spot ${btcChange >= 0 ? '+' : ''}${btcChange.toFixed(2)}% at $${Math.round(btcUsd).toLocaleString()} 路 Sentinel monitoring Signet vault collateral ratio`,
            source: source,
            impact: btcChange < -2 ? ('caution' as const) : ('neutral' as const),
          },
          {
            title: `HBAR trading at $${hbarUsd.toFixed(4)} (${hbarChange >= 0 ? '+' : ''}${hbarChange.toFixed(2)}%) 路 Hedera DeFi health factor telemetry active`,
            source: source,
            impact: 'neutral' as const,
          },
        ];

  const telemetry: MarketTelemetry = {
    timestamp: new Date().toISOString(),
    btcUsd: Number(btcUsd.toFixed(2)),
    btcChange24hPct: Number(btcChange.toFixed(2)),
    ethUsd: Number(ethUsd.toFixed(2)),
    ethChange24hPct: Number(ethChange.toFixed(2)),
    hbarUsd: Number(hbarUsd.toFixed(4)),
    hbarChange24hPct: Number(hbarChange.toFixed(2)),
    volatilityIndex,
    riskRegime,
    source,
    headlines,
  };

  cachedTelemetry = { data: telemetry, expiresAt: now + 25_000 };
  return telemetry;
}
