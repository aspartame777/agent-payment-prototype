// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "./libraries/AgentPayTypes.sol";
import {AgentPayEIP712} from "./libraries/AgentPayEIP712.sol";
import {IDelegationRegistry} from "./interfaces/IDelegationRegistry.sol";

/// @notice Principal-signed bounded delegation registry for the local prototype.
contract DelegationRegistry is IDelegationRegistry {
    bytes32 private constant PAYMENT_RAIL_402 = keccak256("agentpay-402-v1");
    uint256 private constant HKT_OFFSET = 8 hours;

    address public owner;
    address private _paymentContract;

    mapping(bytes32 => AgentPayTypes.DelegationMandate) private _mandates;
    mapping(bytes32 => bool) private _revoked;
    mapping(address => bytes32) public latestMandateHash;
    mapping(bytes32 => mapping(address => bool)) private _recipients;
    mapping(address => mapping(address => mapping(uint256 => uint256))) private _dailySpent;
    mapping(bytes32 => mapping(bytes32 => bool)) private _usedNonces;

    event BudgetConsumed(
        bytes32 indexed mandateHash,
        address indexed agent,
        address indexed recipient,
        uint256 amount,
        bytes32 paymentNonce,
        uint256 day
    );

    modifier onlyOwner() {
        require(msg.sender == owner, "AgentPay: only owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function setPaymentContract(address paymentContract) external onlyOwner {
        require(_paymentContract == address(0), "AgentPay: payment contract already set");
        require(paymentContract != address(0), "AgentPay: zero payment contract");
        _paymentContract = paymentContract;
    }

    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32) {
        return AgentPayEIP712.domainSeparator("AgentPay", "1", address(this));
    }

    function hashMandate(AgentPayTypes.DelegationMandate calldata value)
        external
        pure
        returns (bytes32)
    {
        return AgentPayEIP712.hashMandate(value);
    }

    function registerMandate(
        AgentPayTypes.DelegationMandate calldata value,
        address[] calldata recipients,
        bytes calldata principalSignature
    ) external returns (bytes32 mandateHash) {
        if (value.schemaVersion != AgentPayTypes.SCHEMA_VERSION)
            revert InvalidMandateSchema(value.schemaVersion, AgentPayTypes.SCHEMA_VERSION);
        if (value.principal == address(0) || value.agent == address(0) || value.token == address(0))
            revert InvalidMandateSchema(value.schemaVersion, AgentPayTypes.SCHEMA_VERSION);
        if (value.perTransactionLimit == 0 || value.dailyLimit < value.perTransactionLimit)
            revert InvalidMandateWindow();
        if (value.validUntil <= value.validFrom) revert InvalidMandateWindow();
        if (value.paymentRailHash != PAYMENT_RAIL_402) revert InvalidMandateWindow();
        if (recipients.length == 0) revert InvalidAllowlistEncoding();

        mandateHash = AgentPayEIP712.hashMandate(value);
        if (_mandates[mandateHash].principal != address(0))
            revert MandateAlreadyRegistered(mandateHash);

        address signer = AgentPayEIP712.verify(
            AgentPayEIP712.domainSeparator("AgentPay", "1", address(this)),
            mandateHash,
            principalSignature
        );
        if (signer != value.principal) revert InvalidPrincipalSignature();

        address previous = address(0);
        for (uint256 i = 0; i < recipients.length; i++) {
            address recipient = recipients[i];
            if (recipient == address(0) || (i > 0 && uint160(recipient) <= uint160(previous)))
                revert InvalidAllowlistEncoding();
            previous = recipient;
            _recipients[mandateHash][recipient] = true;
        }

        if (keccak256(abi.encodePacked(recipients)) != value.allowlistHash)
            revert InvalidAllowlistEncoding();

        bytes32 previousHash = latestMandateHash[value.principal];
        if (previousHash != bytes32(0)) {
            uint64 previousNonce = _mandates[previousHash].nonce;
            if (value.nonce <= previousNonce) revert StaleMandateNonce(value.nonce, previousNonce);
            if (!_revoked[previousHash]) {
                _revoked[previousHash] = true;
                emit MandateRevoked(previousHash, value.principal, previousNonce);
            }
        }

        _mandates[mandateHash] = value;
        latestMandateHash[value.principal] = mandateHash;
        emit MandateRegistered(mandateHash, value.principal, value.agent, value.nonce);
    }

    function revokeMandate(bytes32 mandateHash) external {
        AgentPayTypes.DelegationMandate memory value = _mandates[mandateHash];
        if (value.principal == address(0)) revert MandateAlreadyRevoked(mandateHash);
        if (msg.sender != value.principal) revert InvalidPrincipalSignature();
        _revoked[mandateHash] = true;
        emit MandateRevoked(mandateHash, value.principal, value.nonce);
    }

    function consume(
        bytes32 mandateHash,
        address agent,
        address recipient,
        uint256 amount,
        bytes32 paymentNonce
    ) external {
        require(msg.sender == _paymentContract, "AgentPay: only payment contract");
        AgentPayTypes.DelegationMandate memory value = _mandates[mandateHash];
        if (value.principal == address(0)) revert MandateAlreadyRevoked(mandateHash);
        if (_revoked[mandateHash]) revert MandateAlreadyRevoked(mandateHash);
        if (block.timestamp < value.validFrom || block.timestamp >= value.validUntil)
            revert MandateExpired(mandateHash);
        if (agent != value.agent) revert AgentMismatch(value.agent, agent);
        if (amount == 0 || amount > value.perTransactionLimit)
            revert PerTransactionLimitExceeded(value.perTransactionLimit, amount);
        if (!_recipients[mandateHash][recipient])
            revert RecipientNotAllowed(mandateHash, recipient);
        if (paymentNonce == bytes32(0) || _usedNonces[mandateHash][paymentNonce])
            revert PaymentNonceUsed(mandateHash, paymentNonce);

        uint256 day = dayOf(block.timestamp);
        uint256 spent = _dailySpent[value.principal][value.token][day];
        if (spent + amount > value.dailyLimit)
            revert DailyLimitExceeded(value.dailyLimit, spent, amount);

        _usedNonces[mandateHash][paymentNonce] = true;
        _dailySpent[value.principal][value.token][day] = spent + amount;
        emit BudgetConsumed(mandateHash, agent, recipient, amount, paymentNonce, day);
    }

    function mandate(bytes32 mandateHash)
        external
        view
        returns (AgentPayTypes.DelegationMandate memory value, bool revoked)
    {
        value = _mandates[mandateHash];
        revoked = _revoked[mandateHash];
    }

    function isMandateActive(bytes32 mandateHash) external view returns (bool) {
        AgentPayTypes.DelegationMandate memory value = _mandates[mandateHash];
        if (value.principal == address(0) || _revoked[mandateHash]) return false;
        return block.timestamp >= value.validFrom && block.timestamp < value.validUntil;
    }

    function recipientAllowed(bytes32 mandateHash, address recipient)
        external
        view
        returns (bool)
    {
        return _recipients[mandateHash][recipient];
    }

    function dailySpent(bytes32 mandateHash, uint256 day) external view returns (uint256) {
        AgentPayTypes.DelegationMandate storage value = _mandates[mandateHash];
        return _dailySpent[value.principal][value.token][day];
    }

    function dayOf(uint256 timestamp) public pure returns (uint256) {
        return (timestamp + HKT_OFFSET) / 1 days;
    }
}
