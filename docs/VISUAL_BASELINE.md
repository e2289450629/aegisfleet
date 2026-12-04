# Visual Baseline - AegisFleet (Autonomous Multi-Agent Guarded Treasury)

Status: APPROVED

## Design Read & Intensity Dials
- **Design Read**: Institutional Web3 multi-agent risk-guarded treasury command deck (`AegisFleet`) for ETHGlobal Agentic Markets judges and crypto treasury operators, speaking a calm Swiss bullion-ledger and flight-recorder telemetry language with deterministic cryptographic clarity.
- **DESIGN_VARIANCE**: `5/10` (Full-width interactive fleet clearance topology anchored above an asymmetric `7fr : 5fr` equal-height desktop workbench; cleanly stacks to single-column below `960px`).
- **MOTION_INTENSITY**: `4/10` (Purposeful state feedback under `220ms` using `cubic-bezier(0.23, 1, 0.32, 1)` on `transform` and `opacity` only; `:active { transform: scale(0.97) }`; full `prefers-reduced-motion` compliance).
- **VISUAL_DENSITY**: `6/10` (High-signal institutional telemetry with deliberate breathing room between logical groups and zero dead whitespace).

## Product, Audience & Core Jobs
- **Audience**: ETHGlobal judges (evaluating Tachi Bitcoin Signet EVM, ENSv2 Sepolia, and Hedera Smartest DeFi Agent in 2 to 3 minutes) and institutional DeFi risk officers.
- **Core Jobs**:
  1. Run one-click live compliant missions (`ENSv2 resolve -> x402 paid BTC risk signal -> Gemini + Hedera DeFi reasoning -> Tachi GuardedBTCVault ALLOWED rebalance -> Hedera HCS immutable audit log`).
  2. Trigger adversarial rogue-agent simulations proving deterministic on-chain smart contract rejection (`GuardedBTCVault` revert + HCS attack audit + Human-in-the-Loop circuit breaker).
  3. Inspect real on-chain identities (`ENSIP-25`, `ENSIP-26`, `ENSIP-28`, `ENSIP-31`, `EAC` bitmasks, `HCS-14`), live vault parameters, and clickable explorer proofs (`signet.tachibtcscan.com`, `sepolia.etherscan.io`, `hashscan.io/testnet`).

## Target Viewports & Platform Priorities
1. **Scaled Desktop Primary (`1280x613` at Windows 150% DPI)**: Single-line `56px` top bar with zero text wrapping or clipping, primary dual-verdict triggers and live fleet topology visible immediately above the fold, zero horizontal overflow.
2. **Widescreen Desktop (`1380px` container on `1440px-1920px`)**: Equal-height `7fr : 5fr` workbench (`align-items: stretch`) with zero orphaned vertical whitespace on either side.
3. **Mobile (`390x844`)**: Retains wallet connection, mission triggers, horizontally scrollable/zoomable topology, and `>= 44px` touch targets.

## Visual Keywords & Forbidden Directions
- **Keywords**: Sovereign · deterministic · ledger-crisp · auditable · calm.
- **Forbidden**: Generic dark-mode purple/cyan AI glow, gradient headlines, glassmorphism blur cards, thick side-stripe borders (`border-left > 1px`), nested cards, ghost cards (1px border combined with wide drop shadows), raw browser `<select>`, raw jargon on user-facing buttons (`EIP-6963`, `eth_call`), em dashes in UI copy, ant-sized default `Fit` diagrams, or invented metrics.

## Color Strategy (Locked Sovereign Vault Light Theme)
- **Canvas (`--vault-paper`)**: `#F7F6F2` (warm alabaster ledger paper, never pure `#FFF`).
- **Surface (`--vault-card`)**: `#FFFFFF` with subtle `1px solid rgba(20, 23, 26, 0.10)` borders and whisper-quiet single-layer elevation (`0 1px 2px rgba(20, 23, 26, 0.04)`).
- **Subtle Inset (`--vault-inset`)**: `#EFECE5` for inset controls, code/payload inspection wells, and inactive track backgrounds.
- **Four-Tier Ink Hierarchy**:
  - Primary Ink (`--ink-obsidian`): `#14171A` (16:1 contrast)
  - Secondary Ink (`--ink-graphite`): `#3B424A` (9.8:1 contrast)
  - Tertiary Ink (`--ink-slate`): `#5E6771` (5.7:1 contrast)
  - Muted Metadata (`--ink-pewter`): `#6F7883` (4.6:1 contrast, WCAG AA compliant everywhere including placeholders)
- **Single Locked Brand Accent**: Deep Vault Malachite `#0D5C48` (hover `#094737`, active `#073A2D`, soft tint `rgba(13, 92, 72, 0.08)`, focus ring `2px solid #0D5C48` with `2px` offset).
- **Semantic Status Tokens (Always Icon + Text Label)**:
  - Cleared / Allowed: `#0F6E56` ink on `#E8F5F0` fill (`rgba(15, 110, 86, 0.22)` border)
  - Escalation / x402 Toll / Caution: `#B45309` ink on `#FEF3E2` fill (`rgba(180, 83, 9, 0.24)` border)
  - Blocked / Guard Revert: `#B42318` ink on `#FDECEC` fill (`rgba(180, 35, 24, 0.24)` border)

## Typography, Radii & Icons
- **Display & UI**: `'Manrope'`, system sans fallback; `1.25` scale ratio (`11 / 13 / 15 / 18 / 22 / 28px`), heading line-height `1.15`, display tracking `-0.025em`, `text-wrap: balance`.
- **Technical Mono**: `'JetBrains Mono'`, monospace strictly for hashes, addresses, ENSIP keys, HCS sequence IDs, and numerical figures with `font-variant-numeric: tabular-nums`.
- **Radii**: `12px` top-level panels, `8px` buttons/inputs/topology nodes, `9999px` status pills (concentric padding respected).
- **Icons**: `lucide-react` (`16px-18px`, crisp `1.75` stroke weight) + custom SVG brand mark and wallet brand icons.

## UI Hierarchy & Signature Architecture
1. **Top Navigation (`56px`)**: AegisFleet brand shield, 3-chain live telemetry heartbeats (`Sepolia ENSv2`, `Tachi Signet`, `Hedera Testnet`), and `EIP-6963` multi-wallet connector pill with dropdown management (copy, explorer, switch, explicit disconnect).
2. **Signature Hero Band — Interactive 1:1 Fleet Clearance Topology**: Pan/zoomable canvas (`100%` readable 1:1 node scale by default + wide expand toggle) mapping `sentinel -> x402 Gate -> oracle -> executor -> GuardedBTCVault Firewall (Allowed Lane vs Blocked Trap) -> Hedera HCS Recorder`, paired with solid Malachite `Run Compliant Mission` CTA and high-contrast crimson `Simulate Rogue Attack` trigger.
3. **Equal-Height Split Workbench (`7fr : 5fr`)**:
   - Left (`7fr`): Glass-Box Verification Inspector with custom segmented tabs (`Flight Recorder & HCS`, `ENSv2 Identity & EAC`, `Tachi BTC Vault`).
   - Right (`5fr`): Deterministic Policy Guardrails, live market telemetry, and Human-in-the-Loop Approval Queue.
4. **Enterprise Footer**: Architecture overview, live deployed contract/topic directory, and Security & Protocol Disclosure modal.
