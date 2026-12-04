import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  LogOut,
  Wallet,
  Repeat,
} from 'lucide-react';
import type { ChainStatus } from '../../shared/types';
import {
  chainLabelFromHex,
  formatShortAddress,
  type DetectedWallet,
} from '../lib/wallet';

interface TopBarProps {
  chains: ChainStatus[];
  refreshing: boolean;
  onRefresh: () => void;
  connectedAddress: string | null;
  connectedChainHex: string;
  connectedWallet: DetectedWallet | null;
  onOpenWalletModal: () => void;
  onDisconnectWallet: () => void;
  onSelectChainTab: (chain: ChainStatus['key']) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  chains,
  refreshing,
  onRefresh,
  connectedAddress,
  connectedChainHex,
  connectedWallet,
  onOpenWalletModal,
  onDisconnectWallet,
  onSelectChainTab,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  const handleCopy = async () => {
    if (!connectedAddress) return;
    try {
      await navigator.clipboard.writeText(connectedAddress);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard fallback omitted
    }
  };

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a href="#top" className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <svg width="32" height="32" viewBox="0 0 64 64" fill="none">
              <rect width="64" height="64" rx="14" fill="#0D5C48" />
              <path
                d="M32 10L50 18V33.5C50 44.3 42.3 52.8 32 56C21.7 52.8 14 44.3 14 33.5V18L32 10Z"
                fill="#F7F6F2"
                fillOpacity="0.14"
                stroke="#F7F6F2"
                strokeWidth="2.5"
                strokeLinejoin="round"
              />
              <path
                d="M23 33.5L29 39.5L41.5 26"
                stroke="#F7F6F2"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="32" cy="18" r="2.2" fill="#FDE68A" />
            </svg>
          </span>
          <span className="brand-text">
            <span className="brand-name">AegisFleet</span>
            <span className="brand-sub">Guarded Multi-Agent Treasury</span>
          </span>
        </a>

        <nav className="chain-heartbeats" aria-label="Live chain telemetry">
          {chains.map((ch) => (
            <button
              key={ch.key}
              type="button"
              className="chain-pill"
              onClick={() => onSelectChainTab(ch.key)}
              title={`${ch.networkName}: ${ch.blockOrNodeInfo}`}
            >
              <span className={`status-dot ${ch.online ? 'online' : 'offline'}`} />
              <span>{ch.label}</span>
              <span className="chain-latency mono">
                {ch.latencyMs > 0 ? `${ch.latencyMs}ms` : '...'}
              </span>
            </button>
          ))}
        </nav>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={onRefresh}
            disabled={refreshing}
            title="Refresh live on-chain telemetry"
          >
            <RefreshCw size={15} />
            <span>{refreshing ? 'Syncing' : 'Sync'}</span>
          </button>

          {!connectedAddress ? (
            <button type="button" className="btn-primary" onClick={onOpenWalletModal}>
              <Wallet size={15} />
              <span>Connect Wallet</span>
            </button>
          ) : (
            <div className="wallet-menu-wrap" ref={menuRef}>
              <button
                type="button"
                className="wallet-pill"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
              >
                {connectedWallet?.icon && (
                  <img
                    src={connectedWallet.icon}
                    alt=""
                    className="wallet-pill-icon"
                  />
                )}
                <span className="mono">{formatShortAddress(connectedAddress)}</span>
                <ChevronDown size={14} />
              </button>

              {menuOpen && (
                <div className="wallet-dropdown" role="menu">
                  <div className="wallet-dropdown-head">
                    <div className="wallet-dropdown-net">
                      {connectedWallet?.name || 'Connected'} · {chainLabelFromHex(connectedChainHex)}
                    </div>
                    <div className="wallet-dropdown-addr mono">
                      {formatShortAddress(connectedAddress)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="wallet-dropdown-item"
                    onClick={handleCopy}
                    role="menuitem"
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copied ? 'Address copied' : 'Copy full address'}</span>
                  </button>
                  <a
                    href={`https://sepolia.etherscan.io/address/${connectedAddress}`}
                    target="_blank"
                    rel="noreferrer"
                    className="wallet-dropdown-item"
                    role="menuitem"
                  >
                    <ExternalLink size={14} />
                    <span>View on Sepolia Explorer</span>
                  </a>
                  <button
                    type="button"
                    className="wallet-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenWalletModal();
                    }}
                    role="menuitem"
                  >
                    <Repeat size={14} />
                    <span>Switch wallet</span>
                  </button>
                  <button
                    type="button"
                    className="wallet-dropdown-item danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onDisconnectWallet();
                    }}
                    role="menuitem"
                  >
                    <LogOut size={14} />
                    <span>Disconnect</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
