import React, { useState } from 'react';
import { X, ShieldCheck } from 'lucide-react';
import type { ChainStatus, HederaPositionState, VaultPolicyState } from '../../shared/types';

interface EnterpriseFooterProps {
  chains: ChainStatus[];
  vault: VaultPolicyState;
  hedera: HederaPositionState;
}

export const EnterpriseFooter: React.FC<EnterpriseFooterProps> = ({
  chains,
  vault,
  hedera,
}) => {
  const [modalKind, setModalKind] = useState<'security' | 'architecture' | null>(null);

  return (
    <>
      <footer className="site-footer">
        <div className="footer-inner">
          <div>
            <div className="footer-col-title">AegisFleet Control Plane</div>
            <p className="footer-text">
              Autonomous multi-agent BTC and DeFi treasury unifying Tachi Bitcoin Signet EVM policy vaults, Ethereum Sepolia ENSv2 agent identities (ENSIP-25, 26, 28, 31 + EAC), x402 paid risk signals, and Hedera Consensus Service audit logs.
            </p>
          </div>

          <div>
            <div className="footer-col-title">Verified Networks</div>
            <ul className="footer-links">
              {chains.map((ch) => (
                <li key={ch.key}>
                  <a
                    href={ch.explorerBaseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="footer-link"
                  >
                    {ch.label} ({ch.chainId})
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <div className="footer-col-title">Machine &amp; Agent APIs</div>
            <ul className="footer-links">
              <li>
                <a href="/.well-known/agent.json" target="_blank" rel="noreferrer" className="footer-link mono">
                  /.well-known/agent.json
                </a>
              </li>
              <li>
                <a href="/.well-known/x402" target="_blank" rel="noreferrer" className="footer-link mono">
                  /.well-known/x402
                </a>
              </li>
              <li>
                <a href="/api/mcp" target="_blank" rel="noreferrer" className="footer-link mono">
                  /api/mcp (MCP Server)
                </a>
              </li>
              <li>
                <a href="/openapi.json" target="_blank" rel="noreferrer" className="footer-link mono">
                  /openapi.json
                </a>
              </li>
              <li>
                <a href="/llms.txt" target="_blank" rel="noreferrer" className="footer-link mono">
                  /llms.txt (GEO / AI Brief)
                </a>
              </li>
            </ul>
          </div>

          <div>
            <div className="footer-col-title">Governance &amp; Disclosures</div>
            <ul className="footer-links">
              <li>
                <button
                  type="button"
                  className="footer-link"
                  onClick={() => setModalKind('security')}
                >
                  Security &amp; Custody Model
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="footer-link"
                  onClick={() => setModalKind('architecture')}
                >
                  Three-Chain Settlement Spec
                </button>
              </li>
              <li>
                <a href={hedera.hcsExplorerUrl} target="_blank" rel="noreferrer" className="footer-link">
                  Hedera HashScan Audit Topic
                </a>
              </li>
              <li>
                <a href={vault.explorerUrl} target="_blank" rel="noreferrer" className="footer-link">
                  Tachi Signet Vault Explorer
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>AegisFleet · Built for ETHGlobal Agentic Markets 2026</span>
          <span className="mono">
            Non-custodial Testnet Deployment · Zero Mainnet Private Keys
          </span>
        </div>
      </footer>

      {modalKind && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalKind(null);
          }}
        >
          <div className="modal-box wide">
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color="var(--malachite)" />
                <h2 className="modal-title">
                  {modalKind === 'security'
                    ? 'Security & Deterministic Custody Model'
                    : 'Three-Chain Agentic Settlement Architecture'}
                </h2>
              </div>
              <button
                type="button"
                className="zoom-btn"
                onClick={() => setModalKind(null)}
                aria-label="Close disclosure modal"
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              {modalKind === 'security' ? (
                <>
                  <p style={{ fontSize: '0.88rem', color: 'var(--ink-graphite)', lineHeight: 1.55 }}>
                    AegisFleet strictly separates probabilistic AI intelligence from deterministic smart contract execution. AI agents only propose rebalances; hard limits live on-chain inside <code>GuardedBTCVault.sol</code> (Tachi Bitcoin Signet EVM) and <code>HederaDeFiGuard.sol</code> + Hedera Agent Kit <code>AbstractPolicy</code> hooks.
                  </p>
                  <p style={{ fontSize: '0.88rem', color: 'var(--ink-graphite)', lineHeight: 1.55 }}>
                    Even under prompt injection or LLM hallucination, transactions exceeding the single-tx cap, 24-hour rolling budget, or unwhitelisted destination addresses revert deterministically on-chain and are recorded immutably to Hedera Consensus Service (HCS).
                  </p>
                  <p style={{ fontSize: '0.84rem', color: 'var(--ink-slate)', lineHeight: 1.5 }}>
                    Testnet Disclosure: All deployments target Bitcoin Signet (Tachi), Ethereum Sepolia (ENSv2), and Hedera Testnet using isolated testnet-only burner keys. Never send mainnet assets to testnet addresses.
                  </p>
                </>
              ) : (
                <>
                  <p style={{ fontSize: '0.88rem', color: 'var(--ink-graphite)', lineHeight: 1.55 }}>
                    <strong>1. Identity Layer (Sepolia ENSv2):</strong> Three hierarchical subnames (<code>sentinel</code>, <code>oracle</code>, <code>executor</code>) bind to ERC-8004 via ENSIP-25, publish live MCP/A2A endpoints via ENSIP-26, list multi-chain controlled accounts via ENSIP-28, declare settlement terms via ENSIP-31, and enforce Enhanced Access Control (EAC) role bitmasks.
                  </p>
                  <p style={{ fontSize: '0.88rem', color: 'var(--ink-graphite)', lineHeight: 1.55 }}>
                    <strong>2. Machine Commerce &amp; BTC Vault (Tachi Signet EVM):</strong> Sentinel settles HTTP 402 micropayments to Oracle to unlock signed BTC risk telemetry, then Executor submits policy-checked rebalances to <code>GuardedBTCVault.sol</code> using BIP-340 Schnorr EVM transactions.
                  </p>
                  <p style={{ fontSize: '0.88rem', color: 'var(--ink-graphite)', lineHeight: 1.55 }}>
                    <strong>3. DeFi Defense &amp; Black-Box Audit (Hedera Testnet):</strong> Built on <code>@hashgraph/hedera-agent-kit</code> v4 with custom spend-cap policies, executing liquidation defense top-ups and logging every decision and blocked attack to an immutable HCS Topic viewable on HashScan.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
