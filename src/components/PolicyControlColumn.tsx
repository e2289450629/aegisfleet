import React from 'react';
import {
  Shield,
  PauseCircle,
  PlayCircle,
  Check,
  X,
  TrendingUp,
  TrendingDown,
  Newspaper,
  Lock,
  ExternalLink,
  CheckCircle2,
} from 'lucide-react';
import type {
  ChainStatus,
  HederaPositionState,
  MarketTelemetry,
  PendingApproval,
  VaultPolicyState,
} from '../../shared/types';

interface PolicyControlColumnProps {
  chains: ChainStatus[];
  market: MarketTelemetry;
  vault: VaultPolicyState;
  hedera: HederaPositionState;
  approvals: PendingApproval[];
  pauseBusy: boolean;
  resolvingApprovalId: string | null;
  onTogglePause: (paused: boolean) => Promise<void>;
  onResolveApproval: (id: string, decision: 'approve' | 'reject') => Promise<void>;
}

export const PolicyControlColumn: React.FC<PolicyControlColumnProps> = ({
  chains,
  market,
  vault,
  hedera,
  approvals,
  pauseBusy,
  resolvingApprovalId,
  onTogglePause,
  onResolveApproval,
}) => {
  const dailyPct = Math.min(
    100,
    Math.round((vault.dailySpentSats / Math.max(1, vault.dailySpendLimitSats)) * 100)
  );
  const healthFactorPct = Number((hedera.healthFactorBps / 100).toFixed(1));
  const hfBarPct = Math.min(100, Math.round((healthFactorPct / 250) * 100));

  const pendingCount = approvals.filter((a) => a.status === 'pending').length;

  return (
    <aside className="panel" aria-label="Live risk telemetry and guardrail controls">
      {/* 1. Live Spot & Volatility Telemetry */}
      <div className="right-section">
        <div className="section-head">
          <span className="section-label">Live Market &amp; Risk Telemetry</span>
          <span
            className={`badge ${
              market.riskRegime === 'STRESS'
                ? 'crimson'
                : market.riskRegime === 'ELEVATED'
                ? 'amber'
                : 'cleared'
            }`}
          >
            {market.riskRegime} · Vol {market.volatilityIndex}
          </span>
        </div>

        <div className="spot-strip">
          <div className="spot-cell">
            <span className="spot-sym">BTC / USD</span>
            <span className="spot-price mono">${Math.round(market.btcUsd).toLocaleString()}</span>
            <span className={`spot-chg mono ${market.btcChange24hPct >= 0 ? 'up' : 'down'}`}>
              {market.btcChange24hPct >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}{' '}
              {market.btcChange24hPct >= 0 ? '+' : ''}
              {market.btcChange24hPct.toFixed(2)}%
            </span>
          </div>
          <div className="spot-cell">
            <span className="spot-sym">ETH / USD</span>
            <span className="spot-price mono">${Math.round(market.ethUsd).toLocaleString()}</span>
            <span className={`spot-chg mono ${market.ethChange24hPct >= 0 ? 'up' : 'down'}`}>
              {market.ethChange24hPct >= 0 ? '+' : ''}
              {market.ethChange24hPct.toFixed(2)}%
            </span>
          </div>
          <div className="spot-cell">
            <span className="spot-sym">HBAR / USD</span>
            <span className="spot-price mono">${market.hbarUsd.toFixed(4)}</span>
            <span className={`spot-chg mono ${market.hbarChange24hPct >= 0 ? 'up' : 'down'}`}>
              {market.hbarChange24hPct >= 0 ? '+' : ''}
              {market.hbarChange24hPct.toFixed(2)}%
            </span>
          </div>
        </div>

        <div className="headline-list">
          {market.headlines.slice(0, 2).map((h, idx) => (
            <div key={idx} className="headline-item">
              <Newspaper size={13} style={{ flexShrink: 0, marginTop: 3, color: 'var(--ink-pewter)' }} />
              <span>
                {h.title}{' '}
                <span style={{ color: 'var(--ink-pewter)', fontSize: '0.74rem' }}>
                  ({h.source})
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 2. Deterministic Policy Guardrails & Circuit Breaker */}
      <div className="right-section">
        <div className="section-head">
          <span className="section-label">Deterministic On-Chain Guardrails</span>
          <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--ink-pewter)' }}>
            {hedera.hbarBalance.toLocaleString()} HBAR Testnet
          </span>
        </div>

        <div className="guard-meter-block">
          <div className="meter-row">
            <div className="meter-head">
              <span>Tachi 24h Rolling Spend Budget</span>
              <span className="mono">
                {vault.dailySpentSats.toLocaleString()} / {vault.dailySpendLimitSats.toLocaleString()} sats
              </span>
            </div>
            <div className="meter-track">
              <div
                className={`meter-fill ${dailyPct > 80 ? 'danger' : dailyPct > 55 ? 'warn' : ''}`}
                style={{ transform: `scaleX(${Math.max(0.03, dailyPct / 100)})` }}
              />
            </div>
          </div>

          <div className="meter-row">
            <div className="meter-head">
              <span>Hedera DeFi Collateral Health Factor</span>
              <span className="mono">
                {healthFactorPct}% ({hedera.collateralHbar.toLocaleString()} / {hedera.debtHbar.toLocaleString()} HBAR)
              </span>
            </div>
            <div className="meter-track">
              <div
                className={`meter-fill ${healthFactorPct < 140 ? 'danger' : healthFactorPct < 165 ? 'warn' : ''}`}
                style={{ transform: `scaleX(${Math.max(0.08, hfBarPct / 100)})` }}
              />
            </div>
          </div>
        </div>

        <div className="breaker-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Shield size={16} color={vault.paused ? 'var(--crimson-seal-ink)' : 'var(--malachite)'} />
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>
                {vault.paused ? 'Emergency Freeze Engaged' : 'Autonomous Guard Active'}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--ink-slate)' }}>
                {vault.paused
                  ? 'All agent rebalances revert VaultIsPaused()'
                  : `Auto <= ${vault.humanApprovalThresholdSats.toLocaleString()} sats · Cap ${vault.maxSingleTxSats.toLocaleString()} sats`}
              </div>
            </div>
          </div>

          <button
            type="button"
            className={vault.paused ? 'btn-primary' : 'btn-crimson'}
            style={{ height: 32, padding: '0 11px', fontSize: '0.78rem' }}
            disabled={pauseBusy}
            onClick={() => onTogglePause(!vault.paused)}
          >
            {vault.paused ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
            <span>{pauseBusy ? 'Updating...' : vault.paused ? 'Resume' : 'Freeze Vault'}</span>
          </button>
        </div>
      </div>

      {/* 3. Human-in-the-Loop Co-Sign Queue */}
      <div className="right-section">
        <div className="section-head">
          <span className="section-label">Human-in-the-Loop Approval Gate</span>
          <span className={`badge ${pendingCount > 0 ? 'amber' : 'neutral'}`}>
            <Lock size={11} />
            <span>{pendingCount} Pending</span>
          </span>
        </div>

        {approvals.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {approvals.slice(0, 3).map((item) => (
              <div
                key={item.id}
                className={`approval-card ${item.status !== 'pending' ? 'resolved' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: '0.85rem' }} className="mono">
                    {item.amountSats.toLocaleString()} sats · +{item.amountHbar} HBAR
                  </span>
                  <span
                    className={`badge ${
                      item.status === 'pending'
                        ? 'amber'
                        : item.status === 'approved'
                        ? 'cleared'
                        : 'crimson'
                    }`}
                  >
                    {item.status.toUpperCase()}
                  </span>
                </div>
                <p style={{ fontSize: '0.79rem', color: 'var(--ink-graphite)', lineHeight: 1.42 }}>
                  {item.rationale}
                </p>
                <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-pewter)' }}>
                  Action Hash: {item.actionHash.slice(0, 22)}...
                </div>

                {item.status === 'pending' && (
                  <div className="approval-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ height: 32, flex: 1, fontSize: '0.79rem' }}
                      disabled={resolvingApprovalId === item.id}
                      onClick={() => onResolveApproval(item.id, 'approve')}
                    >
                      <Check size={14} />
                      <span>
                        {resolvingApprovalId === item.id ? 'Settling...' : 'Co-Sign & Execute'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-crimson"
                      style={{ height: 32, padding: '0 12px', fontSize: '0.79rem' }}
                      disabled={resolvingApprovalId === item.id}
                      onClick={() => onResolveApproval(item.id, 'reject')}
                    >
                      <X size={14} />
                      <span>Reject</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-well">
            No high-value proposals waiting for human sign-off. Trades above{' '}
            <strong className="mono">{vault.humanApprovalThresholdSats.toLocaleString()} sats</strong> or{' '}
            <strong className="mono">{hedera.humanThresholdHbar} HBAR</strong> automatically pause here until an operator co-signs or rejects. Click <strong>Trigger Human Gate</strong> above to test live.
          </div>
        )}
      </div>

      {/* 4. Enforced Smart-Contract & Hedera Agent Kit Policy Matrix */}
      <div className="right-section">
        <div className="section-head">
          <span className="section-label">Enforced On-Chain &amp; SDK Policy Matrix</span>
          <span className="badge cleared">
            <CheckCircle2 size={11} />
            <span>6 Rules Armed</span>
          </span>
        </div>

        <div className="policy-matrix">
          <div className="policy-rule-cell">
            <span className="policy-rule-k">Tachi Single-Tx Cap</span>
            <span className="policy-rule-v mono">{vault.maxSingleTxSats.toLocaleString()} sats</span>
            <span className="policy-rule-sub mono">ExceedsSingleTxLimit</span>
          </div>
          <div className="policy-rule-cell">
            <span className="policy-rule-k">Autonomous Co-Sign Gate</span>
            <span className="policy-rule-v mono">&gt; {vault.humanApprovalThresholdSats.toLocaleString()} sats</span>
            <span className="policy-rule-sub mono">RequiresHumanApproval</span>
          </div>
          <div className="policy-rule-cell">
            <span className="policy-rule-k">Destination Allowlist</span>
            <span className="policy-rule-v mono">{vault.allowedTargets.length} verified pool</span>
            <span className="policy-rule-sub mono">TargetNotWhitelisted</span>
          </div>
          <div className="policy-rule-cell">
            <span className="policy-rule-k">x402 Proof Mandate</span>
            <span className="policy-rule-v mono">HTTP 402 Exact</span>
            <span className="policy-rule-sub mono">MissingX402SignalProof</span>
          </div>
          <div className="policy-rule-cell">
            <span className="policy-rule-k">Hedera Agent Kit Cap</span>
            <span className="policy-rule-v mono">&lt;= {hedera.maxSingleHedgeHbar} HBAR</span>
            <span className="policy-rule-sub mono">AegisSpendCapPolicy</span>
          </div>
          <div className="policy-rule-cell">
            <span className="policy-rule-k">Destructive Tool Lock</span>
            <span className="policy-rule-v mono">delete_* blocked</span>
            <span className="policy-rule-sub mono">RejectToolPolicy</span>
          </div>
        </div>
      </div>

      {/* 5. Three-Chain Proof & Machine Endpoint Directory */}
      <div className="right-section right-section-anchor">
        <div className="section-head">
          <span className="section-label">Live Proof &amp; Machine Endpoints</span>
          <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--ink-pewter)' }}>
            3 Chains Verified
          </span>
        </div>

        <div className="proof-directory">
          {chains.map((ch) => (
            <div key={ch.key} className="proof-dir-row">
              <div className="proof-dir-left">
                <span className={`status-dot ${ch.online ? 'online' : 'offline'}`} />
                <span className="proof-dir-name">{ch.label}</span>
              </div>
              <a
                href={
                  ch.key === 'hedera'
                    ? hedera.hcsExplorerUrl
                    : ch.key === 'tachi'
                    ? vault.explorerUrl
                    : ch.explorerBaseUrl
                }
                target="_blank"
                rel="noreferrer"
                className="explorer-link mono"
                style={{ fontSize: '0.74rem' }}
              >
                <span>
                  {ch.key === 'hedera'
                    ? hedera.hcsTopicId
                    : ch.liveContractAddress
                    ? `${ch.liveContractAddress.slice(0, 8)}...${ch.liveContractAddress.slice(-4)}`
                    : ch.chainId}
                </span>
                <ExternalLink size={11} />
              </a>
            </div>
          ))}
          <div className="proof-dir-row">
            <div className="proof-dir-left">
              <span className="status-dot online" />
              <span className="proof-dir-name">x402 Paid Risk Signal</span>
            </div>
            <a
              href="/api/x402/btc-risk-signal"
              target="_blank"
              rel="noreferrer"
              className="explorer-link mono"
              style={{ fontSize: '0.74rem' }}
            >
              <span>HTTP 402 Endpoint</span>
              <ExternalLink size={11} />
            </a>
          </div>
          <div className="proof-dir-row">
            <div className="proof-dir-left">
              <span className="status-dot online" />
              <span className="proof-dir-name">ENSIP-26 A2A &amp; MCP</span>
            </div>
            <a
              href="/.well-known/agent.json"
              target="_blank"
              rel="noreferrer"
              className="explorer-link mono"
              style={{ fontSize: '0.74rem' }}
            >
              <span>/.well-known/agent.json</span>
              <ExternalLink size={11} />
            </a>
          </div>
        </div>
      </div>
    </aside>
  );
};
