# AegisFleet

**Autonomous Policy-Guarded BTC & DeFi Multi-Agent Treasury**

Built from scratch for **ETHGlobal Agentic Markets 2026**, targeting:
- **Tachi (Bitcoin Signet EVM)** — Guarded DeFi Vault (`GuardedBTCVault.sol`) + x402 Paid BTC Risk Signals
- **ENS (Ethereum Sepolia ENSv2)** — Hierarchical Agent Subnames + ENSIP-25 / 26 / 28 / 31 + Enhanced Access Control (EAC)
- **Hedera (Smartest DeFi Agent)** — `@hashgraph/hedera-agent-kit` v4 + Custom Spend-Cap `AbstractPolicy` + Immutable HCS Audit Trail + HCS-14 UAID

---

## Problem & Architecture

Autonomous AI agents managing treasury capital create an asymmetric tail risk: a single hallucination or prompt injection can drain funds to an attacker address or breach risk limits.

**AegisFleet** strictly separates **probabilistic AI reasoning** from **deterministic smart contract execution**:

```text
  [1. Sepolia ENSv2]       [2. HTTP x402 Gate]       [3. Signal Oracle]
sentinel.aegisfleet.eth ──▶ HTTP 402 → Pay → 200 ──▶ oracle.aegisfleet.eth
 (ENSIP-25/26/28/31)         (100 sats / $0.005)       (Signed BTC Risk Score)
                                                               │
                                                               ▼
  [6. Hedera HCS Audit]    [5. Guarded Firewall]     [4. AI Coordinator]
  Immutable HCS Topic   ◀── Allowed / Human Gate / ◀── executor.aegisfleet.eth
  (HashScan Verified)       On-Chain Revert Trap       (Gemini + Hedera Agent Kit)
```

### Three-Track Technical Highlights

1. **Tachi Bitcoin Signet EVM (`0x54434849`)**
   - `contracts/GuardedBTCVault.sol` deployed live on Tachi Signet at **`909,469 gas`** (`3,191` runtime bytes, safely within Tachi's `1,000,000 gas` per-tx cap), alongside **`contracts/TachiSignalToken.sol` (`aSIG` ERC-20)** at `518,637 gas`.
   - Enforces hard single-tx caps (`ExceedsSingleTxLimit`), 24-hour rolling spend budgets (`ExceedsDailyLimit`), destination allowlists (`TargetNotWhitelisted`), human-in-the-loop co-sign thresholds (`RequiresHumanApproval`), x402 signal receipt linkage (`MissingX402SignalProof` + `SignalReceiptAlreadyUsed`), and an emergency circuit breaker (`VaultIsPaused`).
   - Uses `@tachibtc/tachi-sdk-ts` + `@noble/curves/secp256k1` BIP-340 Schnorr EVM signing (`buildDeployTx`, `buildCallTx`, `signEVMTx`, `sendEvmTx`, `evmCall`).
   - Exposes a genuine HTTP `402 Payment Required` endpoint (`GET /api/x402/btc-risk-signal`) returning `PAYMENT-REQUIRED` headers until settled via real Hedera `0.01 HBAR` micro-payment + EIP-712 signature.

2. **ENSv2 on Ethereum Sepolia**
   - `contracts/ERC8004AgentRegistry.sol` + Sepolia `UniversalResolver` V2 (`0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`).
   - Resolves three specialized subnames (`sentinel`, `oracle`, `executor`) live on-chain with zero-cache lookup inspector implementing:
     - **ENSIP-25**: Strict bidirectional `agent-registration[<registry>][<agentId>] = "1"` <-> Registry `ensName` verification
     - **ENSIP-26**: Live capability context + clickable MCP (`/api/mcp`) and A2A (`/.well-known/agent.json`) URLs
     - **ENSIP-28**: Live on-chain multi-chain controlled account mappings (Sepolia, Hedera Testnet, Tachi Signet)
     - **ENSIP-31**: Payment settlement asset & chain preferences
     - **Enhanced Access Control (EAC)**: On-chain `ERC8004AgentRegistry.updateAgentRole` transactions allowing live pruning/restoring of compromised agents

3. **Hedera Smartest DeFi Agent (`Chain ID 296`)**
   - Powered by `@hashgraph/hedera-agent-kit` v4.2 + `@hiero-ledger/sdk`, using `coreConsensusPlugin`, `coreAccountPlugin`, `RejectToolPolicy`, `MaxRecipientsPolicy`, and a custom **`AegisSpendCapPolicy extends AbstractPolicy`** actively triggered at runtime.
   - Executes live on-chain transactions on `contracts/HederaDeFiGuard.sol` (`executeDefensiveHedge`, `approveProposal`, `setPaused`) on Hedera Testnet EVM (`https://testnet.hashio.io/api`) with live CoinDesk & Decrypt RSS risk telemetry and an interactive natural-language / Prompt-Injection Sandbox.
   - Commits every compliant hedge, EIP-712 wallet-signed human co-sign, and intercepted rogue attack to an immutable **Hedera Consensus Service (HCS)** topic verifiable on **HashScan**, tagged with **HCS-14** Universal Agent IDs (`uaid:aid:...`).

---

## Live Deployment & On-Chain Verification

- **Live Demo (Public Vercel)**: https://aegisfleet.vercel.app
- **Hedera Testnet HCS Audit Topic**: [`0.0.11738908`](https://hashscan.io/testnet/topic/0.0.11738908)
- **Hedera Testnet `HederaDeFiGuard.sol`**: [`0x557489f77d9c274f3504bd9f17bf364df75fe2a2`](https://hashscan.io/testnet/contract/0x557489f77d9c274f3504bd9f17bf364df75fe2a2)
- **Sepolia ENSv2 Parent Domain**: `aegisfleet.eth` ([Reveal Tx](https://sepolia.etherscan.io/tx/0x463b03b50f61e6ece612482ac579485ac34dec1cda1747532868f622303d9acf))
- **Sepolia ENSv2 `OwnedResolver`**: [`0x0C724a5f7FFDC0F43e9C92162007bb0fe671495D`](https://sepolia.etherscan.io/address/0x0C724a5f7FFDC0F43e9C92162007bb0fe671495D)
- **Sepolia ENSv2 `UserRegistry` Subregistry**: [`0x8dd9E9915007997b7A6F211e3556712fcF939db6`](https://sepolia.etherscan.io/address/0x8dd9E9915007997b7A6F211e3556712fcF939db6) (Hosts live subnames `sentinel.aegisfleet.eth`, `oracle.aegisfleet.eth`, `executor.aegisfleet.eth` with on-chain ENSIP-25 / 26 / 28 / 31 text records)
- **Sepolia `ERC8004AgentRegistry.sol` (3 Agents Live)**: [`0x18f6d30429a34efb871f18ccd57af47d7092cd21`](https://sepolia.etherscan.io/address/0x18f6d30429a34efb871f18ccd57af47d7092cd21)
- **Sepolia ENSv2 `UniversalResolver` V2**: [`0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`](https://sepolia.etherscan.io/address/0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe)
- **Tachi Bitcoin Signet `GuardedBTCVault.sol` (LIVE)**: [`0x2a02960d7f7e0ce0085741ee6db8b8c1e9bb7290`](https://signet.tachibtcscan.com/address/0x2a02960d7f7e0ce0085741ee6db8b8c1e9bb7290) ([Deploy Tx](https://signet.tachibtcscan.com/tx/8047ef3517285bb01ccb17f1939fdba10c065b8b60c5a5c90b7cefa046b58ee7) · `909,469 gas`, [Genesis Allowed Rebalance Tx](https://signet.tachibtcscan.com/tx/0b175a7a80d06b297d49c2fef7c99efbb6d567ad207413795a29fcae8cf955a8) · `20,000 sats`)
- **Tachi Bitcoin Signet `TachiSignalToken.sol` (`aSIG` ERC-20, LIVE)**: [`0xa1e8b3e604738419c929bfce732ce94d3193c935`](https://signet.tachibtcscan.com/address/0xa1e8b3e604738419c929bfce732ce94d3193c935) ([Deploy Tx](https://signet.tachibtcscan.com/tx/fb3b6e83eb2040fac8dceda75ecba290e9f2cd6139acde48906b9b14e5057a1e) · `518,637 gas`)
- **Tachi Bitcoin Signet EVM RPC**: `https://rpc-signet.tachibtc.com` (Chain ID `0x54434849`)

---

## Local Setup & Verification

```bash
npm install
npm run compile:contracts
npm test
npm run build
```

Run local full-stack preview:

```bash
# Terminal 1: API & Multi-Agent Control Plane (port 8787)
npx tsx scripts/dev-server.ts

# Terminal 2: Vite Frontend (port 5173)
npm run dev
```

### Testnet Deployment Scripts (Testnet Burner Accounts Only)

Copy `.env.example` to `.env.local` and configure isolated testnet credentials:

```bash
npm run deploy:tachi
npm run deploy:sepolia
npm run deploy:hedera
```

---

## Machine-Readable Agent Discovery Endpoints

- `GET /.well-known/agent.json` — A2A Agent Card
- `GET /.well-known/x402` — x402 Resource Manifest
- `GET /openapi.json` — OpenAPI 3.1 Specification
- `GET /api/x402/btc-risk-signal` — HTTP 402 Paid Risk Signal Endpoint
- `POST /api/mcp` — Model Context Protocol (JSON-RPC 2.0) Server

## License

MIT
