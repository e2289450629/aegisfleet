// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title HederaDeFiGuard
 * @notice On-chain DeFi liquidation-defense & smart DCA guardrail deployed on Hedera Testnet EVM (Chain ID 296).
 *         Pairs with Hedera Consensus Service (HCS) immutable decision logs and Hedera Agent Kit.
 */
contract HederaDeFiGuard {
    error Unauthorized();
    error GuardPaused();
    error ExceedsMaxHedge(uint256 requested, uint256 maxAllowed);
    error RequiresHumanSignoff(bytes32 proposalId, uint256 amount, uint256 threshold);

    event DefensiveHedgeExecuted(
        uint256 indexed actionId,
        uint256 collateralAddedTinybar,
        uint256 newHealthFactorBps,
        bytes32 indexed x402ProofHash,
        string hcsAuditRef
    );
    event ProposalQueuedForHuman(bytes32 indexed proposalId, uint256 amountTinybar, string rationale);
    event ProposalApproved(bytes32 indexed proposalId, address indexed approver);
    event PauseUpdated(bool paused);

    address public immutable owner;
    address public agent;
    string public hcsTopicId;

    uint256 public collateralTinybar;
    uint256 public debtTinybar;
    uint256 public maxSingleHedgeTinybar;
    uint256 public humanThresholdTinybar;
    uint256 public totalHedges;
    bool public paused;

    mapping(bytes32 => bool) public approvedProposals;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyAgentOrOwner() {
        if (msg.sender != agent && msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(
        address _agent,
        string memory _hcsTopicId,
        uint256 _initialCollateralTinybar,
        uint256 _initialDebtTinybar,
        uint256 _maxSingleHedgeTinybar,
        uint256 _humanThresholdTinybar
    ) {
        owner = msg.sender;
        agent = _agent;
        hcsTopicId = _hcsTopicId;
        collateralTinybar = _initialCollateralTinybar;
        debtTinybar = _initialDebtTinybar;
        maxSingleHedgeTinybar = _maxSingleHedgeTinybar;
        humanThresholdTinybar = _humanThresholdTinybar;
    }

    function healthFactorBps() public view returns (uint256) {
        if (debtTinybar == 0) return 50000;
        return (collateralTinybar * 10000) / debtTinybar;
    }

    function executeDefensiveHedge(
        uint256 amountTinybar,
        bytes32 x402ProofHash,
        string calldata hcsAuditRef
    ) external onlyAgentOrOwner returns (uint256 actionId, uint256 updatedHfBps) {
        if (paused) revert GuardPaused();
        if (amountTinybar > maxSingleHedgeTinybar) {
            revert ExceedsMaxHedge(amountTinybar, maxSingleHedgeTinybar);
        }

        if (amountTinybar > humanThresholdTinybar) {
            bytes32 proposalId = keccak256(abi.encodePacked(amountTinybar, x402ProofHash));
            if (!approvedProposals[proposalId]) {
                revert RequiresHumanSignoff(proposalId, amountTinybar, humanThresholdTinybar);
            }
            approvedProposals[proposalId] = false;
        }

        collateralTinybar += amountTinybar;
        updatedHfBps = healthFactorBps();
        actionId = ++totalHedges;

        emit DefensiveHedgeExecuted(actionId, amountTinybar, updatedHfBps, x402ProofHash, hcsAuditRef);
    }

    function approveProposal(bytes32 proposalId) external onlyOwner {
        approvedProposals[proposalId] = true;
        emit ProposalApproved(proposalId, msg.sender);
    }

    function setHcsTopicId(string calldata _topicId) external onlyOwner {
        hcsTopicId = _topicId;
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseUpdated(_paused);
    }
}
