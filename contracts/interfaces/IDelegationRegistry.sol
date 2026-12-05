// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "../libraries/AgentPayTypes.sol";

/// @notice Registry for Principal-signed AgentPay delegation mandates.
/// The implementing contract is the only authority that decides whether a
/// mandate is active, allowed for a recipient, and able to consume budget.
interface IDelegationRegistry {
    event MandateRegistered(
        bytes32 indexed mandateHash,
        address indexed principal,
        address indexed agent,
        uint64 nonce
    );

    event MandateRevoked(bytes32 indexed mandateHash, address indexed principal, uint64 nonce);

    error InvalidPrincipalSignature();
    error InvalidMandateSchema(uint64 actual, uint64 expected);
    error MandateAlreadyRegistered(bytes32 mandateHash);
    error StaleMandateNonce(uint64 supplied, uint64 latest);
    error MandateAlreadyRevoked(bytes32 mandateHash);
    error MandateExpired(bytes32 mandateHash);
    error InvalidMandateWindow();
    error AgentMismatch(address expected, address actual);
    error RecipientNotAllowed(bytes32 mandateHash, address recipient);
    error PerTransactionLimitExceeded(uint256 limit, uint256 amount);
    error DailyLimitExceeded(uint256 limit, uint256 spent, uint256 amount);
    error PaymentNonceUsed(bytes32 mandateHash, bytes32 paymentNonce);
    error InvalidAllowlistEncoding();

    /// @notice EIP-712 domain separator for delegation mandate signatures.
    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32);

    /// @notice Sets the payment contract allowed to consume budget.
    /// Set once by the deployer during protocol construction.
    function setPaymentContract(address paymentContract) external;

    /// @notice EIP-712 hash of a delegation mandate.
    function hashMandate(AgentPayTypes.DelegationMandate calldata mandate)
        external
        pure
        returns (bytes32);

    /// @notice Registers a Principal-signed mandate together with its sorted,
    /// de-duplicated recipient allowlist. Callable by any account that has a
    /// valid Principal signature. A newer nonce replaces the previous mandate.
    function registerMandate(
        AgentPayTypes.DelegationMandate calldata mandate,
        address[] calldata recipients,
        bytes calldata principalSignature
    ) external returns (bytes32 mandateHash);

    /// @notice Revokes a mandate. Callable only by the mandate principal.
    function revokeMandate(bytes32 mandateHash) external;

    /// @notice Consumes budget for an Agent settlement. Callable only by the
    /// registered AgentPayPayment contract.
    function consume(
        bytes32 mandateHash,
        address agent,
        address recipient,
        uint256 amount,
        bytes32 paymentNonce
    ) external;

    function mandate(bytes32 mandateHash)
        external
        view
        returns (AgentPayTypes.DelegationMandate memory value, bool revoked);

    function isMandateActive(bytes32 mandateHash) external view returns (bool);

    function recipientAllowed(bytes32 mandateHash, address recipient)
        external
        view
        returns (bool);

    /// @notice Returns the principal and token daily total referenced by this mandate.
    function dailySpent(bytes32 mandateHash, uint256 day) external view returns (uint256);

    /// @notice Day index in Hong Kong time. day = (timestamp + 8 hours) / 1 days.
    function dayOf(uint256 timestamp) external pure returns (uint256);
}
