import React, { useCallback, useEffect, useState } from 'react';
import type {
  ChainStatus,
  FleetBootstrapResponse,
  MissionMode,
  MissionRun,
} from '../shared/types';
import {
  fetchBootstrap,
  runMission,
  resolveApproval,
  toggleCircuitBreaker,
  toggleAgentEac,
  resetDemoBudget,
} from './lib/api';
import {
  connectWalletDirect,
  getAvailableWallets,
  initWalletDiscovery,
  requestWithTimeout,
  signOperatorCoSignTypedData,
  type DetectedWallet,
} from './lib/wallet';
import { INITIAL_BOOTSTRAP } from './lib/initialState';
import { TopBar } from './components/TopBar';
import { WalletModal } from './components/WalletModal';
import { FleetTopology } from './components/FleetTopology';
import {
  VerificationWorkbench,
  type WorkbenchTab,
} from './components/VerificationWorkbench';
import { PolicyControlColumn } from './components/PolicyControlColumn';
import { EnterpriseFooter } from './components/EnterpriseFooter';

const DISCONNECT_LOCK_KEY = 'aegisfleet_wallet_disconnected';

export const App: React.FC = () => {
  const [data, setData] = useState<FleetBootstrapResponse>(INITIAL_BOOTSTRAP);
  const [refreshing, setRefreshing] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<WorkbenchTab>('recorder');
  const [mission, setMission] = useState<MissionRun | null>(null);
  const [runningMode, setRunningMode] = useState<MissionMode | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [eacBusyId, setEacBusyId] = useState<number | null>(null);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);

  // Wallet state
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [connectingWalletId, setConnectingWalletId] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [connectedWallet, setConnectedWallet] = useState<DetectedWallet | null>(null);
  const [connectedAddress, setConnectedAddress] = useState<string | null>(null);
  const [connectedChainHex, setConnectedChainHex] = useState<string>('0xaa36a7');

  const syncBootstrap = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const next = await fetchBootstrap();
      setData(next);
      if (next.lastMission) {
        setMission((prev) => prev ?? next.lastMission);
      }
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Unable to reach AegisFleet control plane.'
      );
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    initWalletDiscovery();
    syncBootstrap(false);

    // Silently restore previously authorized browser wallet session unless user manually disconnected
    let cancelled = false;
    const restoreTimer = window.setTimeout(async () => {
      if (cancelled || window.localStorage.getItem(DISCONNECT_LOCK_KEY) === '1') return;
      const candidates = getAvailableWallets().filter((w) => !w.isBinance);
      for (const w of candidates.slice(0, 3)) {
        try {
          const accts = (await requestWithTimeout(
            w.provider.request({ method: 'eth_accounts' }),
            2500
          )) as string[];
          if (!cancelled && Array.isArray(accts) && accts[0]) {
            const chainIdHex = String(
              (await requestWithTimeout(
                w.provider.request({ method: 'eth_chainId' }),
                2500
              ).catch(() => '0xaa36a7')) || '0xaa36a7'
            );
            setConnectedWallet(w);
            setConnectedAddress(accts[0]);
            setConnectedChainHex(chainIdHex);
            break;
          }
        } catch {
          // Ignore silent probe errors
        }
      }
    }, 350);

    const interval = window.setInterval(() => {
      syncBootstrap(true);
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearTimeout(restoreTimer);
      window.clearInterval(interval);
    };
  }, [syncBootstrap]);

  // Listen to active wallet account / chain changes
  useEffect(() => {
    const provider = connectedWallet?.provider;
    if (!provider?.on) return;
    const onAccountsChanged = (accounts: unknown) => {
      if (Array.isArray(accounts) && typeof accounts[0] === 'string') {
        setConnectedAddress(accounts[0]);
      } else {
        setConnectedAddress(null);
        setConnectedWallet(null);
      }
    };
    const onChainChanged = (chainId: unknown) => {
      if (typeof chainId === 'string') setConnectedChainHex(chainId);
    };
    provider.on('accountsChanged', onAccountsChanged);
    provider.on('chainChanged', onChainChanged);
    return () => {
      provider.removeListener?.('accountsChanged', onAccountsChanged);
      provider.removeListener?.('chainChanged', onChainChanged);
    };
  }, [connectedWallet]);

  const handleSelectWallet = async (wallet: DetectedWallet) => {
    setConnectingWalletId(wallet.id);
    setWalletError(null);
    try {
      const { address, chainIdHex } = await connectWalletDirect(wallet);
      window.localStorage.removeItem(DISCONNECT_LOCK_KEY);
      setConnectedWallet(wallet);
      setConnectedAddress(address);
      setConnectedChainHex(chainIdHex);
      setWalletModalOpen(false);
    } catch (err) {
      setWalletError(
        err instanceof Error ? err.message : 'Wallet connection was cancelled or timed out.'
      );
    } finally {
      setConnectingWalletId(null);
    }
  };

  const handleDisconnectWallet = () => {
    window.localStorage.setItem(DISCONNECT_LOCK_KEY, '1');
    setConnectedAddress(null);
    setConnectedWallet(null);
  };

  const handleRunMission = async (mode: MissionMode, customPrompt?: string) => {
    setRunningMode(mode);
    setErrorBanner(null);
    try {
      const res = await runMission(mode, customPrompt);
      setMission(res.mission);
      setData(res.bootstrap);
      setActiveTab('recorder');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Mission execution failed.');
    } finally {
      setRunningMode(null);
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approve' | 'reject') => {
    setResolvingApprovalId(id);
    setErrorBanner(null);
    try {
      const snapshot = data.pendingApprovals.find((p) => p.id === id);
      let operatorAuth:
        | { walletAddress: `0x${string}`; signature: `0x${string}`; chainId: number }
        | undefined;
      if (connectedWallet && connectedAddress && snapshot) {
        operatorAuth = await signOperatorCoSignTypedData({
          wallet: connectedWallet,
          address: connectedAddress,
          chainIdHex: connectedChainHex,
          approvalId: snapshot.id,
          actionHash: snapshot.actionHash,
          decision,
          amountSats: snapshot.amountSats,
          amountHbar: snapshot.amountHbar,
        });
      }
      const res = await resolveApproval(id, decision, snapshot, operatorAuth);
      setData(res.bootstrap);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to resolve approval.');
    } finally {
      setResolvingApprovalId(null);
    }
  };

  const handleResetBudget = async () => {
    try {
      const res = await resetDemoBudget();
      setData(res.bootstrap);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to reset demo budget.');
    }
  };

  const handleTogglePause = async (paused: boolean) => {
    setPauseBusy(true);
    try {
      const res = await toggleCircuitBreaker(paused);
      setData(res.bootstrap);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to toggle circuit breaker.');
    } finally {
      setPauseBusy(false);
    }
  };

  const handleToggleAgentEac = async (agentId: number, active: boolean) => {
    setEacBusyId(agentId);
    try {
      const res = await toggleAgentEac(agentId, active);
      setData(res.bootstrap);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to update EAC permission.');
    } finally {
      setEacBusyId(null);
    }
  };

  const handleSelectChainTab = (chain: ChainStatus['key']) => {
    if (chain === 'sepolia') setActiveTab('ens');
    else if (chain === 'tachi') setActiveTab('tachi');
    else setActiveTab('recorder');
  };

  return (
    <div id="top" className="app-shell">
      <TopBar
        chains={data?.chains ?? []}
        refreshing={refreshing}
        onRefresh={() => syncBootstrap(false)}
        connectedAddress={connectedAddress}
        connectedChainHex={connectedChainHex}
        connectedWallet={connectedWallet}
        onOpenWalletModal={() => {
          setWalletError(null);
          setWalletModalOpen(true);
        }}
        onDisconnectWallet={handleDisconnectWallet}
        onSelectChainTab={handleSelectChainTab}
      />

      <main className="main-wrap">
        {errorBanner && (
          <div
            role="alert"
            style={{
              padding: '10px 14px',
              borderRadius: '8px',
              background: 'var(--crimson-seal-bg)',
              border: '1px solid var(--crimson-seal-border)',
              color: 'var(--crimson-seal-ink)',
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            {errorBanner}
          </div>
        )}

        <FleetTopology
          agents={data.agents}
          vault={data.vault}
          hedera={data.hedera}
          mission={mission}
          runningMode={runningMode}
          onRunMission={handleRunMission}
          onFocusTab={setActiveTab}
        />

        <div className="workbench-grid">
          <div className="workbench-col">
            <VerificationWorkbench
              activeTab={activeTab}
              onChangeTab={setActiveTab}
              mission={mission}
              auditLogs={data.recentAuditLogs}
              agents={data.agents}
              vault={data.vault}
              hedera={data.hedera}
              onToggleAgentEac={handleToggleAgentEac}
              eacBusyId={eacBusyId}
            />
          </div>

          <div className="workbench-col">
            <PolicyControlColumn
              chains={data.chains}
              market={data.market}
              vault={data.vault}
              hedera={data.hedera}
              approvals={data.pendingApprovals}
              connectedAddress={connectedAddress}
              pauseBusy={pauseBusy}
              resolvingApprovalId={resolvingApprovalId}
              onTogglePause={handleTogglePause}
              onResolveApproval={handleResolveApproval}
              onResetBudget={handleResetBudget}
            />
          </div>
        </div>
      </main>

      <EnterpriseFooter
        chains={data.chains}
        vault={data.vault}
        hedera={data.hedera}
      />

      <WalletModal
        open={walletModalOpen}
        connectingId={connectingWalletId}
        errorMsg={walletError}
        onClose={() => setWalletModalOpen(false)}
        onSelectWallet={handleSelectWallet}
      />
    </div>
  );
};
