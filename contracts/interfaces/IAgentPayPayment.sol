// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "../libraries/AgentPayTypes.sol";

/// @notice Contract-enforced 402 payment path. The implementing contract is
/// the final authority for intent, mandate, VASP attestation and settlement.
interface IAgentPayPayment {
    event PaymentSettled(
        bytes32 indexed paymentId,
        bytes32 indexed invoiceId,
        bytes32 indexed mandateHash,
        address principal,
        address agent,
        address merchant,
        address recipient,
        address token,
        uint256 amount,
        bytes32 travelRulePayloadHash,
        bytes32 transactionReference,
        bytes32 complianceProofHash
    );

    error InvalidMerchantSignature();
    error InvalidIntentSchema(uint64 actual, uint64 expected);
    error InvoiceExpired(bytes32 invoiceId);
    error InvoiceAlreadySettled(bytes32 invoiceId);
    error IntentMandateMismatch();
    error VaspAttestationInvalid(bytes32 vaspId);
    error TravelRuleBindingMismatch();
    error ComplianceProofInvalid();

    /// @notice EIP-712 domain separator for payment intent and merchant signatures.
    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32);

    /// @notice EIP-712 hash of a payment intent.
    function hashPaymentIntent(AgentPayTypes.PaymentIntent calldata intent)
        external
        pure
        returns (bytes32);

    /// @notice Canonical payment id bound to one intent and one mandate.
    /// It excludes travelRulePayloadHash so the payload hash can be computed
    /// after paymentId without creating a circular hash dependency.
    function computePaymentId(
        AgentPayTypes.PaymentIntent calldata intent,
        bytes32 mandateHash
    ) external view returns (bytes32);

    /// @notice Verifies mandate, merchant signature, both VASP attestations,
    /// optional compliance proof, executes the token transfer, and records the receipt.
    function settle(
        AgentPayTypes.SettlementInput calldata input
    ) external returns (bytes32 paymentId);

    function isSettled(bytes32 paymentId) external view returns (bool);

    function payment(bytes32 paymentId)
        external
        view
        returns (
            bytes32 invoiceId,
            bytes32 mandateHash,
            address principal,
            address agent,
            address merchant,
            address recipient,
            address token,
            uint256 amount,
            bytes32 travelRulePayloadHash,
            bytes32 transactionReference,
            bytes32 complianceProofHash
        );
}
