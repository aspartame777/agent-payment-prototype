// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Prototype {
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

contract PaymentRegistry {
    address public immutable authorizedAgent;

    struct Payment {
        address principal;
        address agent;
        address recipient;
        address token;
        uint256 amount;
        bytes32 travelRuleHash;
        bytes32 authorizationIdHash;
        uint64 timestamp;
    }

    mapping(bytes32 => Payment) public payments;
    event PaymentRecorded(
        bytes32 indexed paymentId,
        address indexed principal,
        address indexed recipient,
        address agent,
        address token,
        uint256 amount,
        bytes32 travelRuleHash,
        bytes32 authorizationIdHash
    );

    constructor(address agent) {
        require(agent != address(0), "zero agent");
        authorizedAgent = agent;
    }

    function payAndRecord(
        bytes32 paymentId,
        address principal,
        address recipient,
        address token,
        uint256 amount,
        bytes32 travelRuleHash,
        bytes32 authorizationIdHash
    ) external {
        require(msg.sender == authorizedAgent, "unauthorized agent");
        require(paymentId != bytes32(0), "empty payment id");
        require(payments[paymentId].timestamp == 0, "payment already recorded");
        require(principal != address(0) && recipient != address(0), "zero address");
        require(amount > 0, "zero amount");
        require(travelRuleHash != bytes32(0), "empty travel rule hash");
        require(IERC20Prototype(token).transferFrom(principal, recipient, amount), "token transfer failed");
        payments[paymentId] = Payment({
            principal: principal,
            agent: msg.sender,
            recipient: recipient,
            token: token,
            amount: amount,
            travelRuleHash: travelRuleHash,
            authorizationIdHash: authorizationIdHash,
            timestamp: uint64(block.timestamp)
        });
        emit PaymentRecorded(paymentId, principal, recipient, msg.sender, token, amount, travelRuleHash, authorizationIdHash);
    }
}
