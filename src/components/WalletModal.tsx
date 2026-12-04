import React, { useEffect, useState } from 'react';
import { X, ExternalLink, AlertTriangle, ShieldCheck } from 'lucide-react';
import {
  getAvailableWallets,
  INSTALLABLE_WALLETS,
  WALLET_ICONS,
  type DetectedWallet,
} from '../lib/wallet';

interface WalletModalProps {
  open: boolean;
  connectingId: string | null;
  errorMsg: string | null;
  onClose: () => void;
  onSelectWallet: (wallet: DetectedWallet) => void;
}

export const WalletModal: React.FC<WalletModalProps> = ({
  open,
  connectingId,
  errorMsg,
  onClose,
  onSelectWallet,
}) => {
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);

  useEffect(() => {
    if (!open) return;
    setWallets(getAvailableWallets());
    const timer = window.setTimeout(() => setWallets(getAvailableWallets()), 220);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onEsc);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallet-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box">
        <div className="modal-head">
          <h2 id="wallet-modal-title" className="modal-title">
            Connect Operator Wallet
          </h2>
          <button
            type="button"
            className="zoom-btn"
            onClick={onClose}
            aria-label="Close wallet dialog"
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ fontSize: '0.84rem', color: 'var(--ink-slate)' }}>
            Optional for live read-only inspection and missions. Connect a testnet wallet to co-sign operator approvals or inspect Sepolia governance permissions.
          </p>

          {errorMsg && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'var(--crimson-seal-bg)',
                border: '1px solid var(--crimson-seal-border)',
                color: 'var(--crimson-seal-ink)',
                fontSize: '0.82rem',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '8px',
              }}
            >
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {wallets.length > 0 ? (
            <>
              <div className="section-label">Detected Browser Wallets</div>
              {wallets.map((wallet) => (
                <button
                  key={wallet.id}
                  type="button"
                  className="wallet-row-btn"
                  onClick={() => onSelectWallet(wallet)}
                  disabled={connectingId !== null}
                >
                  <span className="wallet-row-left">
                    <img
                      src={wallet.icon}
                      alt=""
                      className="wallet-row-icon"
                    />
                    <span>
                      <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                        {wallet.name}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--ink-slate)' }}>
                        {wallet.isOkx
                          ? 'Direct provider ready'
                          : wallet.isBinance
                          ? 'May be region-restricted in some jurisdictions'
                          : 'Detected extension'}
                      </div>
                    </span>
                  </span>
                  <span className={`badge ${wallet.isOkx ? 'cleared' : 'neutral'}`}>
                    {connectingId === wallet.id ? 'Connecting...' : 'Connect'}
                  </span>
                </button>
              ))}
            </>
          ) : (
            <>
              <div className="section-label">Install a Supported Wallet Extension</div>
              {INSTALLABLE_WALLETS.map((item) => (
                <a
                  key={item.id}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="wallet-row-btn"
                >
                  <span className="wallet-row-left">
                    <img
                      src={WALLET_ICONS[item.id]}
                      alt=""
                      className="wallet-row-icon"
                    />
                    <span>
                      <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{item.name}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--ink-slate)' }}>
                        {item.tagline}
                      </div>
                    </span>
                  </span>
                  <ExternalLink size={15} color="var(--ink-slate)" />
                </a>
              ))}
            </>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              paddingTop: '6px',
              fontSize: '0.76rem',
              color: 'var(--ink-pewter)',
            }}
          >
            <ShieldCheck size={14} color="var(--cleared-ink)" />
            <span>Non-custodial read and co-sign session. AegisFleet never requests private keys.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
