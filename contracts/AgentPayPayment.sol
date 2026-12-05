// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "./libraries/AgentPayTypes.sol";
import {AgentPayEIP712} from "./libraries/AgentPayEIP712.sol";
import {IAgentPayPayment} from "./interfaces/IAgentPayPayment.sol";
import {IDelegationRegistry} from "./interfaces/IDelegationRegistry.sol";
import {IVaspRegistry} from "./interfaces/IVaspRegistry.sol";

interface IERC20Prototype {
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

/// @notice Contract-enforced 402 payment path for delegated agent payments.
contract AgentPayPayment is IAgentPayPayment {
    bytes32 private constant PAYMENT_RAIL_402 = keccak256("agentpay-402-v1");
    bytes32 private constant TRAVEL_RULE_PROFILE = keccak256("IVMS101-MANDATORY-v1");

    IDelegationRegistry public immutable delegationRegistry;
    IVaspRegistry public immutable vaspRegistry;

    struct Payment {
        bytes32 invoiceId;
        bytes32 mandateHash;
        address principal;
        address agent;
        address merchant;
        address recipient;
        address token;
        uint256 amount;
        bytes32 travelRulePayloadHash;
        bytes32 transactionReference;
        bytes32 complianceProofHash;
    }

    mapping(bytes32 => Payment) private _payments;
    mapping(bytes32 => bool) private _settledInvoices;

    constructor(address delegationRegistry_, address vaspRegistry_) {
        require(delegationRegistry_ != address(0), "AgentPay: zero delegation registry");
        require(vaspRegistry_ != address(0), "AgentPay: zero vasp registry");
        delegationRegistry = IDelegationRegistry(delegationRegistry_);
        vaspRegistry = IVaspRegistry(vaspRegistry_);
    }

    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32) {
        return AgentPayEIP712.domainSeparator("AgentPay", "1", address(this));
    }

    function hashPaymentIntent(AgentPayTypes.PaymentIntent calldata intent)
        external
        pure
        returns (bytes32)
    {
        return AgentPayEIP712.hashPaymentIntent(intent);
    }

    function computePaymentId(
        AgentPayTypes.PaymentIntent calldata intent,
        bytes32 mandateHash
    ) external view returns (bytes32) {
        return _computePaymentId(intent, mandateHash);
    }

    function _computePaymentId(
        AgentPayTypes.PaymentIntent calldata intent,
        bytes32 mandateHash
    ) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                intent.schemaVersion,
                intent.invoiceId,
                mandateHash,
                intent.merchant,
                intent.payee,
                intent.token,
                intent.amount,
                intent.expiresAt,
                intent.resourceHash,
                intent.travelRuleProfileHash
            )
        );
    }

    function settle(
        AgentPayTypes.SettlementInput calldata input
    ) external returns (bytes32 paymentId) {
        AgentPayTypes.PaymentIntent calldata intent = input.intent;
        if (intent.schemaVersion != AgentPayTypes.SCHEMA_VERSION)
            revert InvalidIntentSchema(intent.schemaVersion, AgentPayTypes.SCHEMA_VERSION);
        if (intent.invoiceId == bytes32(0) || intent.merchant == address(0) ||
            intent.payee == address(0) || intent.token == address(0) || intent.amount == 0)
            revert InvalidIntentSchema(intent.schemaVersion, AgentPayTypes.SCHEMA_VERSION);
        if (block.timestamp >= intent.expiresAt) revert InvoiceExpired(intent.invoiceId);
        if (intent.travelRulePayloadHash == bytes32(0)) revert InvalidIntentSchema(intent.schemaVersion, AgentPayTypes.SCHEMA_VERSION);
        if (intent.travelRuleProfileHash != TRAVEL_RULE_PROFILE) revert InvalidIntentSchema(intent.schemaVersion, AgentPayTypes.SCHEMA_VERSION);

        bytes32 intentHash = AgentPayEIP712.hashPaymentIntent(intent);
        address merchant = AgentPayEIP712.verify(
            AgentPayEIP712.domainSeparator("AgentPay", "1", address(this)),
            intentHash,
            input.merchantSignature
        );
        if (merchant != intent.merchant) revert InvalidMerchantSignature();

        AgentPayTypes.DelegationMandate memory mandate;
        bool revoked;
        (mandate, revoked) = delegationRegistry.mandate(input.mandateHash);
        if (mandate.principal == address(0) || revoked)
            revert IDelegationRegistry.MandateAlreadyRevoked(input.mandateHash);
        if (mandate.token != intent.token || mandate.paymentRailHash != PAYMENT_RAIL_402)
            revert IntentMandateMismatch();

        paymentId = _computePaymentId(intent, input.mandateHash);
        if (_settledInvoices[intent.invoiceId] || _payments[paymentId].amount != 0)
            revert InvoiceAlreadySettled(intent.invoiceId);

        _checkAttestation(input.attestationA, intentHash, paymentId, intent.travelRulePayloadHash);
        _checkAttestation(input.attestationB, intentHash, paymentId, intent.travelRulePayloadHash);
        if (input.attestationA.attestation.vaspId == input.attestationB.attestation.vaspId)
            revert VaspAttestationInvalid(input.attestationA.attestation.vaspId);

        _verifyCompliance(input, intentHash, paymentId);
        bytes32 complianceProofHash = input.complianceProof.length == 0
            ? bytes32(0)
            : keccak256(input.complianceProof);

        delegationRegistry.consume(input.mandateHash, msg.sender, intent.payee, intent.amount, paymentId);

        _settledInvoices[intent.invoiceId] = true;
        Payment storage record = _payments[paymentId];
        record.invoiceId = intent.invoiceId;
        record.mandateHash = input.mandateHash;
        record.principal = mandate.principal;
        record.agent = msg.sender;
        record.merchant = intent.merchant;
        record.recipient = intent.payee;
        record.token = intent.token;
        record.amount = intent.amount;
        record.travelRulePayloadHash = intent.travelRulePayloadHash;
        record.transactionReference = paymentId;
        record.complianceProofHash = complianceProofHash;

        require(IERC20Prototype(intent.token).transferFrom(mandate.principal, intent.payee, intent.amount), "AgentPay: transfer failed");

        emit PaymentSettled(
            paymentId,
            record.invoiceId,
            record.mandateHash,
            record.principal,
            record.agent,
            record.merchant,
            record.recipient,
            record.token,
            record.amount,
            record.travelRulePayloadHash,
            record.transactionReference,
            record.complianceProofHash
        );
    }

    function _verifyCompliance(
        AgentPayTypes.SettlementInput calldata,
        bytes32,
        bytes32
    ) internal virtual {}

    function _checkAttestation(
        AgentPayTypes.SignedVaspAttestation calldata signed,
        bytes32 intentHash,
        bytes32 paymentId,
        bytes32 payloadHash
    ) private view {
        AgentPayTypes.VaspAttestation calldata attestation = signed.attestation;
        if (attestation.schemaVersion != AgentPayTypes.SCHEMA_VERSION)
            revert VaspAttestationInvalid(attestation.vaspId);
        if (attestation.paymentIntentHash != intentHash ||
            attestation.transactionReference != paymentId ||
            attestation.travelRulePayloadHash != payloadHash ||
            attestation.messageIdHash == bytes32(0))
            revert VaspAttestationInvalid(attestation.vaspId);
        if (!vaspRegistry.verifyAttestation(attestation, signed.signature))
            revert VaspAttestationInvalid(attestation.vaspId);
    }

    function isSettled(bytes32 paymentId) external view returns (bool) {
        return _payments[paymentId].amount != 0;
    }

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
        )
    {
        Payment storage record = _payments[paymentId];
        return (
            record.invoiceId,
            record.mandateHash,
            record.principal,
            record.agent,
            record.merchant,
            record.recipient,
            record.token,
            record.amount,
            record.travelRulePayloadHash,
            record.transactionReference,
            record.complianceProofHash
        );
    }
}
