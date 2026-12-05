// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ERC8004AgentRegistry
 * @notice Sepolia on-chain AI Agent Identity Registry for ENSIP-25 bidirectional verification
 *         (`agent-registration[<registry>][<agentId>] = "1"`) + Enhanced Access Control bitmasks.
 */
contract ERC8004AgentRegistry {
    uint256 public constant ROLE_MONITOR = 1 << 0;
    uint256 public constant ROLE_SIGNAL_ORACLE = 1 << 1;
    uint256 public constant ROLE_EXECUTE_VAULT = 1 << 2;
    uint256 public constant ROLE_POLICY_ADMIN = 1 << 3;

    struct AgentRecord {
        address owner;
        address wallet;
        string ensName;
        string hcs14Uaid;
        string mcpEndpoint;
        uint256 roleMask;
        bool active;
        uint64 registeredAt;
    }

    address public immutable fleetAdmin;
    uint256 public nextAgentId = 1;
    mapping(uint256 => AgentRecord) public agents;

    event AgentRegistered(
        uint256 indexed agentId,
        address indexed wallet,
        string ensName,
        string hcs14Uaid,
        uint256 roleMask
    );
    event AgentRoleUpdated(uint256 indexed agentId, uint256 roleMask, bool active);

    error OnlyAdmin();
    error InvalidWallet();
    error EmptyEnsName();
    error UnknownAgent(uint256 agentId);

    modifier onlyAdmin() {
        if (msg.sender != fleetAdmin) revert OnlyAdmin();
        _;
    }

    constructor() {
        fleetAdmin = msg.sender;
    }

    function registerAgent(
        address wallet,
        string calldata ensName,
        string calldata hcs14Uaid,
        string calldata mcpEndpoint,
        uint256 roleMask
    ) external onlyAdmin returns (uint256 agentId) {
        if (wallet == address(0)) revert InvalidWallet();
        if (bytes(ensName).length == 0) revert EmptyEnsName();
        agentId = nextAgentId++;
        agents[agentId] = AgentRecord({
            owner: msg.sender,
            wallet: wallet,
            ensName: ensName,
            hcs14Uaid: hcs14Uaid,
            mcpEndpoint: mcpEndpoint,
            roleMask: roleMask,
            active: true,
            registeredAt: uint64(block.timestamp)
        });
        emit AgentRegistered(agentId, wallet, ensName, hcs14Uaid, roleMask);
    }

    function updateAgentRole(uint256 agentId, uint256 roleMask, bool active) external onlyAdmin {
        if (agents[agentId].registeredAt == 0) revert UnknownAgent(agentId);
        agents[agentId].roleMask = roleMask;
        agents[agentId].active = active;
        emit AgentRoleUpdated(agentId, roleMask, active);
    }

    function hasRole(uint256 agentId, uint256 roleBit) external view returns (bool) {
        AgentRecord storage rec = agents[agentId];
        return rec.active && (rec.roleMask & roleBit) == roleBit;
    }

    function totalAgents() external view returns (uint256) {
        return nextAgentId - 1;
    }
}
