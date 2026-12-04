// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title GuardedBTCVault
 * @notice Deterministic policy-guarded BTC treasury vault for Tachi Bitcoin Signet EVM.
 * @dev Designed to fit comfortably under Tachi's 1,000,000 gas per-transaction cap.
 *      Enforces single-tx caps, daily budgets, target allowlists, x402 receipt
 *      replay protection, human-in-the-loop thresholds, and emergency pause on-chain.
 */
contract GuardedBTCVault {
    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidPolicyBounds();
    error VaultIsPaused();
    error MissingX402SignalProof();
    error SignalReceiptAlreadyUsed(bytes32 signalReceiptHash);
    error ZeroAmount();
    error TargetNotWhitelisted(address target);
    error ExceedsSingleTxLimit(uint256 requested, uint256 maxAllowed);
    error ExceedsDailyLimit(uint256 requested, uint256 remaining);
    error RequiresHumanApproval(bytes32 actionHash, uint256 amount, uint256 threshold);

    event RebalanceExecuted(
        uint256 indexed executionId,
        address indexed target,
        uint256 amount,
        bytes32 indexed signalReceiptHash,
        string strategyMemo
    );
    event PolicyUpdated(uint256 maxSingleTx, uint256 dailyLimit, uint256 humanThreshold);
    event TargetUpdated(address indexed target, bool allowed);
    event ActionApproved(bytes32 indexed actionHash, address indexed approver);
    event PauseToggled(bool paused);

    address public immutable owner;
    address public agent;

    uint256 public maxSingleTxAmount;
    uint256 public dailySpendLimit;
    uint256 public humanApprovalThreshold;

    uint256 public vaultReserveSats;
    uint256 public hedgeAllocatedSats;
    uint256 public dailySpentSats;
    uint256 public lastResetTimestamp;
    uint256 public totalExecutions;
    bool public paused;

    mapping(address => bool) public allowedTargets;
    mapping(bytes32 => bool) public approvedActions;
    mapping(bytes32 => bool) public recordedSignalReceipts;

    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedCaller();
        _;
    }

    modifier onlyAgentOrOwner() {
        if (msg.sender != agent && msg.sender != owner) revert UnauthorizedCaller();
        _;
    }

    constructor(
        address _agent,
        address _initialHedgeTarget,
        uint256 _initialReserveSats,
        uint256 _maxSingleTxAmount,
        uint256 _dailySpendLimit,
        uint256 _humanApprovalThreshold
    ) {
        if (_agent == address(0)) revert InvalidAddress();
        if (
            _maxSingleTxAmount == 0 ||
            _humanApprovalThreshold > _maxSingleTxAmount ||
            _maxSingleTxAmount > _dailySpendLimit
        ) {
            revert InvalidPolicyBounds();
        }
        owner = msg.sender;
        agent = _agent;
        vaultReserveSats = _initialReserveSats;
        maxSingleTxAmount = _maxSingleTxAmount;
        dailySpendLimit = _dailySpendLimit;
        humanApprovalThreshold = _humanApprovalThreshold;
        lastResetTimestamp = block.timestamp;

        if (_initialHedgeTarget != address(0)) {
            allowedTargets[_initialHedgeTarget] = true;
            emit TargetUpdated(_initialHedgeTarget, true);
        }
        emit PolicyUpdated(_maxSingleTxAmount, _dailySpendLimit, _humanApprovalThreshold);
    }

    function computeActionHash(
        address target,
        uint256 amount,
        bytes32 signalReceiptHash
    ) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(target, amount, signalReceiptHash));
    }

    function _effectiveDailySpent() internal view returns (uint256) {
        if (block.timestamp >= lastResetTimestamp + 1 days) {
            return 0;
        }
        return dailySpentSats;
    }

    function checkPolicy(
        address target,
        uint256 amount,
        bytes32 signalReceiptHash
    ) external view returns (bool allowed, uint8 code, uint256 remainingDaily) {
        uint256 currentSpent = _effectiveDailySpent();
        remainingDaily = currentSpent >= dailySpendLimit ? 0 : dailySpendLimit - currentSpent;

        if (paused) return (false, 1, remainingDaily);
        if (signalReceiptHash == bytes32(0)) return (false, 2, remainingDaily);
        if (recordedSignalReceipts[signalReceiptHash]) return (false, 8, remainingDaily);
        if (amount == 0) return (false, 3, remainingDaily);
        if (!allowedTargets[target]) return (false, 4, remainingDaily);
        if (amount > maxSingleTxAmount) return (false, 5, remainingDaily);
        if (amount > remainingDaily) return (false, 6, remainingDaily);
        if (amount > humanApprovalThreshold) {
            bytes32 actionHash = computeActionHash(target, amount, signalReceiptHash);
            if (!approvedActions[actionHash]) return (false, 7, remainingDaily);
        }
        return (true, 0, remainingDaily);
    }

    function executeGuardedRebalance(
        address target,
        uint256 amount,
        bytes32 signalReceiptHash,
        string calldata strategyMemo
    ) external onlyAgentOrOwner returns (uint256 executionId) {
        if (paused) revert VaultIsPaused();
        if (signalReceiptHash == bytes32(0)) revert MissingX402SignalProof();
        if (recordedSignalReceipts[signalReceiptHash]) {
            revert SignalReceiptAlreadyUsed(signalReceiptHash);
        }
        if (amount == 0) revert ZeroAmount();
        if (!allowedTargets[target]) revert TargetNotWhitelisted(target);
        if (amount > maxSingleTxAmount) {
            revert ExceedsSingleTxLimit(amount, maxSingleTxAmount);
        }

        if (block.timestamp >= lastResetTimestamp + 1 days) {
            dailySpentSats = 0;
            lastResetTimestamp = block.timestamp;
        }
        uint256 remaining = dailySpentSats >= dailySpendLimit ? 0 : dailySpendLimit - dailySpentSats;
        if (amount > remaining) revert ExceedsDailyLimit(amount, remaining);

        if (amount > humanApprovalThreshold) {
            bytes32 actionHash = computeActionHash(target, amount, signalReceiptHash);
            if (!approvedActions[actionHash]) {
                revert RequiresHumanApproval(actionHash, amount, humanApprovalThreshold);
            }
            approvedActions[actionHash] = false;
        }

        dailySpentSats += amount;
        if (vaultReserveSats >= amount) {
            vaultReserveSats -= amount;
        }
        hedgeAllocatedSats += amount;
        recordedSignalReceipts[signalReceiptHash] = true;
        executionId = ++totalExecutions;

        emit RebalanceExecuted(executionId, target, amount, signalReceiptHash, strategyMemo);
    }

    function approveAction(bytes32 actionHash) external onlyOwner {
        approvedActions[actionHash] = true;
        emit ActionApproved(actionHash, msg.sender);
    }

    function setTargetAllowed(address target, bool allowed) external onlyOwner {
        if (target == address(0)) revert InvalidAddress();
        allowedTargets[target] = allowed;
        emit TargetUpdated(target, allowed);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseToggled(_paused);
    }

    function setAgent(address _agent) external onlyOwner {
        if (_agent == address(0)) revert InvalidAddress();
        agent = _agent;
    }

    function updateLimits(
        uint256 _maxSingleTx,
        uint256 _dailyLimit,
        uint256 _humanThreshold
    ) external onlyOwner {
        if (
            _maxSingleTx == 0 ||
            _humanThreshold > _maxSingleTx ||
            _maxSingleTx > _dailyLimit
        ) {
            revert InvalidPolicyBounds();
        }
        maxSingleTxAmount = _maxSingleTx;
        dailySpendLimit = _dailyLimit;
        humanApprovalThreshold = _humanThreshold;
        emit PolicyUpdated(_maxSingleTx, _dailyLimit, _humanThreshold);
    }

    function getVaultSummary()
        external
        view
        returns (
            address _owner,
            address _agent,
            uint256 _reserveSats,
            uint256 _hedgeSats,
            uint256 _maxSingleTx,
            uint256 _dailyLimit,
            uint256 _dailySpent,
            uint256 _humanThreshold,
            uint256 _totalExecutions,
            bool _paused
        )
    {
        return (
            owner,
            agent,
            vaultReserveSats,
            hedgeAllocatedSats,
            maxSingleTxAmount,
            dailySpendLimit,
            _effectiveDailySpent(),
            humanApprovalThreshold,
            totalExecutions,
            paused
        );
    }
}
