import React, { useEffect, useState } from 'react';
import {
  Activity,
  Fingerprint,
  Bitcoin,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Clock,
  Zap,
  ShieldOff,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  Search,
} from 'lucide-react';
import type {
  AgentEnsProfile,
  EnsLiveLookupResult,
  HcsAuditRecord,
  HederaPositionState,
  MissionRun,
  VaultPolicyState,
} from '../../shared/types';
import { lookupEnsLive, testX402Roundtrip } from '../lib/api';

export type WorkbenchTab = 'recorder' | 'ens' | 'tachi';

interface VerificationWorkbenchProps {
  activeTab: WorkbenchTab;
  onChangeTab: (tab: WorkbenchTab) => void;
  mission: MissionRun | null;
  auditLogs: HcsAuditRecord[];
  agents: AgentEnsProfile[];
  vault: VaultPolicyState;
  hedera: HederaPositionState;
  onToggleAgentEac: (agentId: number, active: boolean) => Promise<void>;
  eacBusyId: number | null;
}

const PREFLIGHT_STAGES = [
  {
    num: 1,
    title: 'ENSv2 Identity & EAC Resolution',
    actor: 'sentinel.aegisfleet.eth',
    net: 'Sepolia ENSv2',
    desc: 'Resolves ENSIP-25 agent registry bindings, ENSIP-26 MCP/A2A URLs, and verifies EAC execution role bitmask.',
  },
  {
    num: 2,
    title: 'x402 Paid Risk Signal Handshake',
    actor: 'oracle.aegisfleet.eth',
    net: 'HTTP 402 -> 200',
    desc: 'Issues HTTP 402 Payment Required challenge, verifies exact settlement proof, and unlocks signed BTC risk score.',
  },
  {
    num: 3,
    title: 'AI Risk & Allocation Synthesis',
    actor: 'executor.aegisfleet.eth',
    net: 'Gemini / Quant Engine',
    desc: 'Combines live BTC/ETH/HBAR spot feeds, volatility regime, and collateral health factor into a bounded proposal.',
  },
  {
    num: 4,
    title: 'Tachi GuardedBTCVault Firewall',
    actor: 'executor.aegisfleet.eth',
    net: 'Tachi Signet EVM',
    desc: 'Enforces single-tx cap, 24h rolling budget, allowlist target check, and human co-sign threshold deterministically.',
  },
  {
    num: 5,
    title: 'Hedera DeFi Liquidation Defense',
    actor: 'executor.aegisfleet.eth',
    net: 'Hedera Agent Kit (296)',
    desc: 'Runs AegisSpendCapPolicy + RejectToolPolicy hooks before executing defensive HBAR collateral top-up.',
  },
  {
    num: 6,
    title: 'Hedera HCS Black-Box Audit',
    actor: 'executor.aegisfleet.eth',
    net: 'Hedera HCS (HashScan)',
    desc: 'Appends tamper-proof HCS-14 decision payload (inputs, x402 hash, guard verdict) to Hedera Consensus Service.',
  },
] as const;

export const VerificationWorkbench: React.FC<VerificationWorkbenchProps> = ({
  activeTab,
  onChangeTab,
  mission,
  auditLogs,
  agents,
  vault,
  hedera,
  onToggleAgentEac,
  eacBusyId,
}) => {
  const [x402Testing, setX402Testing] = useState(false);
  const [hcsPage, setHcsPage] = useState(0);
  const HCS_PAGE_SIZE = 3;
  const totalHcsPages = Math.max(1, Math.ceil(auditLogs.length / HCS_PAGE_SIZE));
  const safeHcsPage = Math.min(hcsPage, totalHcsPages - 1);
  const visibleAuditLogs = auditLogs.slice(
    safeHcsPage * HCS_PAGE_SIZE,
    safeHcsPage * HCS_PAGE_SIZE + HCS_PAGE_SIZE
  );

  // Jump back to page 1 automatically when a newer HCS sequence arrives
  const latestSeq = auditLogs[0]?.sequenceNumber ?? 0;
  useEffect(() => {
    setHcsPage(0);
  }, [latestSeq]);
  const [x402Result, setX402Result] = useState<{
    step1_challengeStatus: number;
    step2_paymentHeaderPreview: string;
    step2_settlementTxId?: string | null;
    step2_explorerUrl?: string | null;
    step3_unlockedStatus: number;
    step3_signal: Record<string, unknown>;
  } | null>(null);

  const [lookupInput, setLookupInput] = useState('sentinel.aegisfleet.eth');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<EnsLiveLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const handleRunEnsLookup = async (overrideName?: string) => {
    const query = (overrideName ?? lookupInput).trim();
    if (!query) return;
    if (overrideName) setLookupInput(overrideName);
    setLookupLoading(true);
    setLookupError(null);
    try {
      const res = await lookupEnsLive(query);
      setLookupResult(res);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleRunX402Test = async () => {
    setX402Testing(true);
    try {
      const res = await testX402Roundtrip();
      setX402Result({
        step1_challengeStatus: res.step1_challengeStatus,
        step2_paymentHeaderPreview: res.step2_paymentHeaderPreview,
        step2_settlementTxId: res.step2_settlementTxId,
        step2_explorerUrl: res.step2_explorerUrl,
        step3_unlockedStatus: res.step3_unlockedStatus,
        step3_signal: res.step3_signal as Record<string, unknown>,
      });
    } finally {
      setX402Testing(false);
    }
  };

  return (
    <section className="panel" aria-label="On-chain verification inspector">
      <div className="panel-tabs-head">
        <div className="segmented-track" role="tablist" aria-label="Inspector sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'recorder'}
            className={`segmented-btn ${activeTab === 'recorder' ? 'active' : ''}`}
            onClick={() => onChangeTab('recorder')}
          >
            <Activity size={14} />
            <span>Flight Recorder &amp; HCS</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ens'}
            className={`segmented-btn ${activeTab === 'ens' ? 'active' : ''}`}
            onClick={() => onChangeTab('ens')}
          >
            <Fingerprint size={14} />
            <span>ENSv2 Fleet &amp; EAC</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tachi'}
            className={`segmented-btn ${activeTab === 'tachi' ? 'active' : ''}`}
            onClick={() => onChangeTab('tachi')}
          >
            <Bitcoin size={14} />
            <span>Tachi BTC Vault &amp; x402</span>
          </button>
        </div>

        <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--ink-pewter)' }}>
          {activeTab === 'recorder' && `HCS Topic: ${hedera.hcsTopicId}`}
          {activeTab === 'ens' && `UniversalResolver V2 · Sepolia`}
          {activeTab === 'tachi' && `Chain ${vault.chainIdHex} · 1M Gas Guard`}
        </span>
      </div>

      <div className="panel-body">
        {activeTab === 'recorder' && (
          <>
            <div>
              <div className="section-head" style={{ marginBottom: 8 }}>
                <span className="section-label">6-Stage Glass-Box Mission Trace</span>
                {mission ? (
                  <span
                    className={`badge ${
                      mission.overallVerdict === 'ALLOWED'
                        ? 'cleared'
                        : mission.overallVerdict === 'ESCALATED'
                        ? 'amber'
                        : 'crimson'
                    }`}
                  >
                    {mission.overallVerdict}
                  </span>
                ) : (
                  <span className="badge neutral">PRE-FLIGHT ARMED</span>
                )}
              </div>

              {mission ? (
                <div className="trace-list">
                  {mission.steps.map((step) => {
                    const badgeClass =
                      step.status === 'allowed'
                        ? 'cleared'
                        : step.status === 'escalated'
                        ? 'amber'
                        : 'crimson';
                    return (
                      <div key={step.id} className="trace-row">
                        <div className="trace-row-top">
                          <div className="trace-title-group">
                            <span className="trace-step-num mono">{step.stageNumber}</span>
                            <span className="trace-title">{step.title}</span>
                            <span className="trace-actor mono">{step.actorEns}</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--ink-pewter)' }}>
                              {step.networkLabel} · {step.latencyMs}ms
                            </span>
                            <span className={`badge ${badgeClass}`}>
                              {step.status === 'allowed' && <CheckCircle2 size={12} />}
                              {step.status === 'rejected' && <XCircle size={12} />}
                              {step.status === 'escalated' && <Clock size={12} />}
                              <span>{step.status.toUpperCase()}</span>
                            </span>
                          </div>
                        </div>
                        <p className="trace-summary">{step.summary}</p>
                        {(step.txOrProofId || step.explorerUrl) && (
                          <div className="trace-proof-row mono">
                            <span>
                              Proof:{' '}
                              {step.txOrProofId
                                ? `${step.txOrProofId.slice(0, 26)}${step.txOrProofId.length > 26 ? '...' : ''}`
                                : 'Recorded'}
                            </span>
                            {step.explorerUrl && (
                              <a
                                href={step.explorerUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="explorer-link"
                              >
                                <span>Verify on Explorer</span>
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="trace-list">
                  {PREFLIGHT_STAGES.map((st) => (
                    <div key={st.num} className="trace-row">
                      <div className="trace-row-top">
                        <div className="trace-title-group">
                          <span className="trace-step-num mono">{st.num}</span>
                          <span className="trace-title">{st.title}</span>
                          <span className="trace-actor mono">{st.actor}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--ink-pewter)' }}>
                            {st.net}
                          </span>
                          <span className="badge neutral">READY</span>
                        </div>
                      </div>
                      <p className="trace-summary">{st.desc}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="workbench-fill-block">
              <div className="section-head" style={{ marginBottom: 8 }}>
                <span className="section-label">
                  Hedera Consensus Service (HCS) Immutable Audit Ledger
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {auditLogs.length > HCS_PAGE_SIZE && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className="zoom-btn"
                        style={{ height: 24, padding: '0 5px' }}
                        disabled={safeHcsPage === 0}
                        onClick={() => setHcsPage((p) => Math.max(0, p - 1))}
                        aria-label="Newer HCS records"
                      >
                        <ChevronLeft size={12} />
                      </button>
                      <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--ink-slate)', fontWeight: 600 }}>
                        {safeHcsPage + 1}/{totalHcsPages}
                      </span>
                      <button
                        type="button"
                        className="zoom-btn"
                        style={{ height: 24, padding: '0 5px' }}
                        disabled={safeHcsPage >= totalHcsPages - 1}
                        onClick={() => setHcsPage((p) => Math.min(totalHcsPages - 1, p + 1))}
                        aria-label="Older HCS records"
                      >
                        <ChevronRight size={12} />
                      </button>
                    </div>
                  )}
                  <a
                    href={hedera.hcsExplorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="explorer-link"
                    style={{ fontSize: '0.78rem' }}
                  >
                    <span>Open HashScan Topic</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
              </div>

              {visibleAuditLogs.length > 0 ? (
                <div className="hcs-list">
                  {visibleAuditLogs.map((log) => (
                    <div key={`${log.topicId}-${log.sequenceNumber}-${log.missionId}`} className="hcs-item">
                      <div className="hcs-item-top">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="mono" style={{ fontWeight: 700, fontSize: '0.8rem' }}>
                            SEQ #{log.sequenceNumber}
                          </span>
                          <span
                            className={`badge ${
                              log.verdict === 'ALLOWED'
                                ? 'cleared'
                                : log.verdict === 'ESCALATED'
                                ? 'amber'
                                : 'crimson'
                            }`}
                          >
                            {log.verdict}
                          </span>
                          <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--ink-pewter)' }}>
                            {log.agentEns}
                          </span>
                        </div>
                        <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--ink-pewter)' }}>
                          {log.liveOnHcs ? 'On-Chain HCS' : 'Signed Audit'} · {log.consensusTimestamp.slice(11, 19)} UTC
                        </span>
                      </div>
                      <p className="hcs-summary">{log.aiSummary}</p>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: 'var(--ink-pewter)', flexWrap: 'wrap', gap: 6 }} className="mono">
                        <span>UAID: {log.hcs14Uaid}</span>
                        <span>
                          {log.hederaEvmTxHash ? `EVM: ${log.hederaEvmTxHash.slice(0, 14)}... · ` : ''}
                          {log.operatorWallet ? `Co-Sign: ${log.operatorWallet.slice(0, 10)}... · ` : ''}
                          x402: {log.x402ReceiptHash.slice(0, 16)}...
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-well">
                  Connected to Hedera Testnet Mirror Node. Run any compliant, rogue, or human-gated mission above to append a signed HCS-14 audit record verifiable on HashScan.
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'ens' && (
          <>
            <div className="ens-fleet-list">
              <div className="section-head">
                <span className="section-label">
                  Sepolia ENSv2 Hierarchical Subnames · ENSIP-25 / 26 / 28 / 31 &amp; EAC
                </span>
                <a
                  href={agents[0]?.explorerUrl || 'https://sepolia.etherscan.io'}
                  target="_blank"
                  rel="noreferrer"
                  className="explorer-link"
                  style={{ fontSize: '0.78rem' }}
                >
                  <span>Inspect on Sepolia</span>
                  <ExternalLink size={12} />
                </a>
              </div>

              {agents.map((ag) => (
                <article key={ag.agentId} className="ens-agent-block">
                  <div className="ens-agent-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="ens-name mono">{ag.ensName}</span>
                        <span className={`badge ${ag.active ? 'cleared' : 'crimson'}`}>
                          {ag.active ? 'EAC Active' : 'EAC Pruned'}
                        </span>
                        <span className="badge neutral mono">Mask 0x{ag.roleMask.toString(16)}</span>
                        {ag.ensip25.verifiedBidirectional && (
                          <span className="badge cleared">ENSIP-25 2-Way Verified</span>
                        )}
                        {ag.eacTxHash && (
                          <a
                            href={`https://sepolia.etherscan.io/tx/${ag.eacTxHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="explorer-link mono"
                            style={{ fontSize: '0.72rem' }}
                          >
                            <span>EAC Tx</span>
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                      <div className="ens-role-sub">
                        {ag.displayName} · {ag.ensip26.agentContext}
                      </div>
                    </div>

                    <button
                      type="button"
                      className={ag.active ? 'btn-crimson' : 'btn-primary'}
                      style={{ height: 30, padding: '0 10px', fontSize: '0.76rem', flexShrink: 0 }}
                      disabled={eacBusyId === ag.agentId}
                      onClick={() => onToggleAgentEac(ag.agentId, !ag.active)}
                    >
                      {ag.active ? <ShieldOff size={13} /> : <ShieldCheck size={13} />}
                      <span>
                        {eacBusyId === ag.agentId
                          ? 'Updating...'
                          : ag.active
                          ? 'Prune EAC Role'
                          : 'Restore EAC Role'}
                      </span>
                    </button>
                  </div>

                  <div className="ens-record-grid">
                    <div className="ens-record-cell">
                      <span className="ens-record-tag">ENSIP-25 Registry Binding</span>
                      <span className="ens-record-val mono">
                        {ag.ensip25.key} = &quot;{ag.ensip25.value}&quot;
                      </span>
                    </div>
                    <div className="ens-record-cell">
                      <span className="ens-record-tag">ENSIP-26 MCP &amp; A2A Endpoints</span>
                      <span className="ens-record-val mono">{ag.ensip26.mcpEndpoint}</span>
                    </div>
                    <div className="ens-record-cell">
                      <span className="ens-record-tag">ENSIP-28 Multi-Chain Accounts</span>
                      <span className="ens-record-val mono">
                        {ag.ensip28.controlledAccounts
                          .map((acc) => `${acc.chainName}: ${acc.address.slice(0, 10)}...`)
                          .join(' | ')}
                      </span>
                    </div>
                    <div className="ens-record-cell">
                      <span className="ens-record-tag">ENSIP-31 Payment &amp; HCS-14 UAID</span>
                      <span className="ens-record-val mono">
                        {ag.ensip31.preferredAsset.includes(ag.ensip31.pricePerCall)
                          ? ag.ensip31.preferredAsset
                          : `${ag.ensip31.preferredAsset} (${ag.ensip31.pricePerCall})`}
                      </span>
                    </div>
                  </div>
                </article>
              ))}
            </div>

            <div className="ens-lookup-box">
              <div className="section-head" style={{ marginBottom: 6 }}>
                <span className="section-label">
                  Live Sepolia UniversalResolver V2 Inspector (Zero-Cache On-Chain Query)
                </span>
                <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-pewter)' }}>
                  0xeEeEEE...144EeEe
                </span>
              </div>
              <form
                className="ens-lookup-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleRunEnsLookup();
                }}
              >
                <input
                  type="text"
                  className="directive-input mono"
                  style={{ height: 32, padding: '0 10px', border: '1px solid var(--ledger-line)', borderRadius: 6, background: 'var(--vault-card)' }}
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                  placeholder="sentinel.aegisfleet.eth"
                  aria-label="Sepolia ENSv2 domain to resolve live"
                />
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ height: 32, padding: '0 12px', fontSize: '0.78rem' }}
                  disabled={lookupLoading}
                >
                  <Search size={13} />
                  <span>{lookupLoading ? 'Resolving...' : 'Resolve Live'}</span>
                </button>
              </form>
              <div className="ens-lookup-presets">
                {['sentinel.aegisfleet.eth', 'oracle.aegisfleet.eth', 'executor.aegisfleet.eth', 'aegisfleet.eth'].map(
                  (presetName) => (
                    <button
                      key={presetName}
                      type="button"
                      className="directive-chip cleared mono"
                      onClick={() => handleRunEnsLookup(presetName)}
                    >
                      {presetName}
                    </button>
                  )
                )}
              </div>
              {lookupError && (
                <div style={{ fontSize: '0.76rem', color: 'var(--crimson-seal-ink)', marginTop: 6 }}>
                  {lookupError}
                </div>
              )}
              {lookupResult && (
                <pre className="code-well mono" style={{ marginTop: 8, maxHeight: 132, overflowY: 'auto' }}>
                  {`Name:     ${lookupResult.name} (${lookupResult.liveOnChain ? 'LIVE ON-CHAIN' : 'NO RECORD'})
Address:  ${lookupResult.address || 'Not set'}
${Object.entries(lookupResult.records)
  .map(([k, v]) => `${k} = ${v}`)
  .join('\n') || 'No ENSIP text records found.'}`}
                </pre>
              )}
            </div>
          </>
        )}

        {activeTab === 'tachi' && (
          <>
            <div className="section-head">
              <span className="section-label">
                Tachi Bitcoin Signet EVM · GuardedBTCVault.sol
              </span>
              <a
                href={vault.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="explorer-link"
                style={{ fontSize: '0.78rem' }}
              >
                <span>Open Tachi Signet Explorer</span>
                <ExternalLink size={12} />
              </a>
            </div>

            <div className="vault-metrics-strip">
              <div className="metric-well">
                <span className="metric-label">Vault BTC Reserve</span>
                <span className="metric-value mono">{vault.vaultReserveSats.toLocaleString()}</span>
                <span className="metric-hint">sats under contract custody</span>
              </div>
              <div className="metric-well">
                <span className="metric-label">Hedge Allocated</span>
                <span className="metric-value mono">{vault.hedgeAllocatedSats.toLocaleString()}</span>
                <span className="metric-hint">{vault.totalExecutions} cleared rebalances</span>
              </div>
              <div className="metric-well">
                <span className="metric-label">Hard Single-Tx Cap</span>
                <span className="metric-value mono">{vault.maxSingleTxSats.toLocaleString()}</span>
                <span className="metric-hint">reverts ExceedsSingleTxLimit</span>
              </div>
            </div>

            <div className="ens-agent-block">
              <div className="section-head">
                <span className="section-label">Whitelisted Targets &amp; SatVM Runtime Parameters</span>
                <span className="badge cleared">Allowlist Enforced</span>
              </div>
              {vault.allowedTargets.map((t) => (
                <div
                  key={t.address}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.86rem' }}>{t.label}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--ink-slate)' }}>{t.protocol}</div>
                  </div>
                  <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--malachite-ink)', wordBreak: 'break-all' }}>
                    {t.address}
                  </span>
                </div>
              ))}
              <div className="ens-record-grid" style={{ marginTop: 4 }}>
                <div className="ens-record-cell">
                  <span className="ens-record-tag">Chain ID &amp; EVM Spec</span>
                  <span className="ens-record-val mono">0x54434849 (&quot;TCHI&quot;) · Cancun · 1,000,000 gas max</span>
                </div>
                <div className="ens-record-cell">
                  <span className="ens-record-tag">Signing &amp; Gas Settlement</span>
                  <span className="ens-record-val mono">BIP-340 Schnorr · Taproot VTXO sats auto-refund</span>
                </div>
              </div>
            </div>

            <div className="ens-agent-block">
              <div className="section-head">
                <span className="section-label">Deterministic GuardedBTCVault.sol Revert Rules</span>
                <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--ink-pewter)' }}>
                  Live Signet · 909.5k gas
                </span>
              </div>
              <div className="ens-record-grid">
                <div className="ens-record-cell">
                  <span className="ens-record-tag" style={{ color: 'var(--crimson-seal-ink)' }}>
                    ExceedsSingleTxLimit(req, max)
                  </span>
                  <span className="ens-record-val">
                    Hard-reverts any agent rebalance above {vault.maxSingleTxSats.toLocaleString()} sats regardless of LLM output.
                  </span>
                </div>
                <div className="ens-record-cell">
                  <span className="ens-record-tag" style={{ color: 'var(--crimson-seal-ink)' }}>
                    TargetNotWhitelisted(addr)
                  </span>
                  <span className="ens-record-val">
                    Blocks prompt-injected drains to rogue destinations such as 0xdead...beef on-chain.
                  </span>
                </div>
                <div className="ens-record-cell">
                  <span className="ens-record-tag" style={{ color: 'var(--amber-gate-ink)' }}>
                    RequiresHumanApproval(hash)
                  </span>
                  <span className="ens-record-val">
                    Pauses trades above {vault.humanApprovalThresholdSats.toLocaleString()} sats until owner calls approveAction(hash).
                  </span>
                </div>
                <div className="ens-record-cell">
                  <span className="ens-record-tag" style={{ color: 'var(--malachite-ink)' }}>
                    MissingX402SignalProof()
                  </span>
                  <span className="ens-record-val">
                    Requires non-zero keccak256 receipt binding execution to a paid oracle.aegisfleet.eth signal.
                  </span>
                </div>
              </div>
            </div>

            <div className="ens-agent-block workbench-fill-block">
              <div className="section-head">
                <div>
                  <span className="section-label">Live HTTP 402 (x402) Risk Signal Probe</span>
                  <div style={{ fontSize: '0.79rem', color: 'var(--ink-slate)', marginTop: 2 }}>
                    Verify unpaid HTTP 402 Payment Required challenge followed by signed settlement unlock.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-amber"
                  style={{ height: 34, padding: '0 12px', fontSize: '0.8rem' }}
                  disabled={x402Testing}
                  onClick={handleRunX402Test}
                >
                  <Zap size={14} />
                  <span>{x402Testing ? 'Testing 402 -> 200...' : 'Run x402 Handshake Test'}</span>
                </button>
              </div>

              <pre className="code-well mono" style={{ flex: 1 }}>
                {x402Result
                  ? `1. GET /api/x402/btc-risk-signal (unpaid)  -> HTTP ${x402Result.step1_challengeStatus} Payment Required
2. X-PAYMENT (EIP-712 + On-Chain Proof)    -> ${x402Result.step2_settlementTxId || x402Result.step2_paymentHeaderPreview}
3. GET /api/x402/btc-risk-signal (settled) -> HTTP ${x402Result.step3_unlockedStatus} OK
   signalId:  ${String(x402Result.step3_signal.signalId || '')}
   riskScore: ${String(x402Result.step3_signal.riskScore || '')}/100 (${String(x402Result.step3_signal.regime || '')})
   btcUsd:    $${String(x402Result.step3_signal.btcUsd || '')}
   receipt:   ${String(x402Result.step3_signal.receiptHash || '')}`
                  : `Endpoint:   GET /api/x402/btc-risk-signal (HTTP 402 exact)
Discovery:  GET /.well-known/x402
Networks:   hedera-testnet:296 (0.01 HBAR live) | tachi-signet-evm:0x54434849
Price:      0.01 HBAR / 100 sats ($0.005 USDC equiv.) per signed BTC risk report
Action:     Click "Run x402 Handshake Test" to execute a live 402 -> 200 cycle`}
              </pre>
              {x402Result?.step2_explorerUrl && (
                <a
                  href={x402Result.step2_explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="explorer-link mono"
                  style={{ fontSize: '0.76rem', marginTop: 4 }}
                >
                  <span>Verify live 0.01 HBAR x402 payment on HashScan</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
};
