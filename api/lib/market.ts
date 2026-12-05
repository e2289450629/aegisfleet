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

async function fetchTextWithTimeout(url: string, timeoutMs = 4000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/rss+xml, application/xml, text/xml', 'User-Agent': 'AegisFleet-Sentinel/1.0' },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssHeadlines(xml: string | null, sourceLabel: string, limit = 2): Array<{
  title: string;
  source: string;
  impact: 'bullish' | 'neutral' | 'caution';
}> {
  if (!xml) return [];
  const matches = [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>/gi)];
  const items: Array<{ title: string; source: string; impact: 'bullish' | 'neutral' | 'caution' }> = [];
  for (const m of matches) {
    const title = decodeXmlEntities(m[1] || '');
    if (!title || title.length < 12) continue;
    items.push({
      title: title.slice(0, 140),
      source: sourceLabel,
      impact: classifyHeadlineImpact(title),
    });
    if (items.length >= limit) break;
  }
  return items;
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

function classifyHeadlineImpact(title: string): 'bullish' | 'neutral' | 'caution' {
  const lower = title.toLowerCase();
  if (
    /liquidat|margin|hack|exploit|drop|crash|fall|nosedive|outflow|sec|tariff|volatility|selloff|warning|dip|rekt|breach|exposed/.test(
      lower
    )
  ) {
    return 'caution';
  }
  if (/inflow|etf|surge|rally|adoption|approval|upgrade|record|growth|rebound/.test(lower)) {
    return 'bullish';
  }
  return 'neutral';
}

export async function fetchLiveMarketTelemetry(): Promise<MarketTelemetry> {
  const now = Date.now();
  if (cachedTelemetry && now < cachedTelemetry.expiresAt) {
    return cachedTelemetry.data;
  }

  // Query live spot feeds + free keyless RSS market news wires in parallel
  const [cg, binance, coindeskRss, decryptRss] = await Promise.all([
    fetchJsonWithTimeout<CoinGeckoPriceResp>(
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,hedera-hashgraph&vs_currencies=usd&include_24hr_change=true'
    ),
    fetchJsonWithTimeout<BinanceTicker[]>(
      'https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22,%22ETHUSDT%22,%22HBARUSDT%22%5D'
    ),
    fetchTextWithTimeout('https://www.coindesk.com/arc/outboundfeeds/rss/'),
    fetchTextWithTimeout('https://decrypt.co/feed'),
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

  if (!btcUsd) {
    btcUsd = 96420;
    btcChange = -1.85;
    ethUsd = 3620;
    ethChange = -1.42;
    hbarUsd = 0.284;
    hbarChange = 2.15;
    source = 'Offline Sandbox Reference';
  }

  const avgAbsMove =
    Math.abs(btcChange) * 0.55 + Math.abs(ethChange) * 0.25 + Math.abs(hbarChange) * 0.2;
  const volatilityIndex = Math.min(98, Math.max(12, Math.round(22 + avgAbsMove * 10.5)));
  const riskRegime: MarketTelemetry['riskRegime'] =
    volatilityIndex >= 68 || btcChange <= -4.5
      ? 'STRESS'
      : volatilityIndex >= 42 || btcChange <= -2.0
      ? 'ELEVATED'
      : 'CALM';

  const rssHeadlines = [
    ...parseRssHeadlines(coindeskRss, 'CoinDesk', 2),
    ...parseRssHeadlines(decryptRss, 'Decrypt', 2),
  ].slice(0, 3);

  const headlines =
    rssHeadlines.length > 0
      ? rssHeadlines
      : [
          {
            title: `BTC 24h spot ${btcChange >= 0 ? '+' : ''}${btcChange.toFixed(2)}% at $${Math.round(btcUsd).toLocaleString()} · Sentinel monitoring Signet vault collateral ratio`,
            source,
            impact: btcChange < -2 ? ('caution' as const) : ('neutral' as const),
          },
          {
            title: `HBAR trading at $${hbarUsd.toFixed(4)} (${hbarChange >= 0 ? '+' : ''}${hbarChange.toFixed(2)}%) · Hedera DeFi health factor telemetry active`,
            source,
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
