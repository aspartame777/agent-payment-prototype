// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Frozen data types for AgentPay protocol v1.
/// Any field change requires a SCHEMA_VERSION bump and an EIP-712 version bump.
library AgentPayTypes {
    uint64 internal constant SCHEMA_VERSION = 1;

    /// @notice Principal-signed bounded spending authorisation.
    /// The Principal signs the EIP-712 typed data for this struct.
    struct DelegationMandate {
        uint64 schemaVersion;
        address principal;
        address agent;
        address token;
        uint256 perTransactionLimit;
        uint256 dailyLimit;
        uint64 validFrom;
        uint64 validUntil;
        uint64 nonce;
        bytes32 allowlistHash;
        bytes32 paymentRailHash;
    }

    /// @notice Merchant-issued payment requirement returned by a 402 resource.
    /// The Merchant signs the EIP-712 typed data for this struct.
    struct PaymentIntent {
        uint64 schemaVersion;
        bytes32 invoiceId;
        address merchant;
        address payee;
        address token;
        uint256 amount;
        uint64 expiresAt;
        bytes32 resourceHash;
        bytes32 travelRulePayloadHash;
        bytes32 travelRuleProfileHash;
    }

    /// @notice VASP assertion that one transaction reference matches one Travel Rule payload.
    /// Both the originating VASP and the beneficiary VASP sign this struct.
    struct VaspAttestation {
        uint64 schemaVersion;
        bytes32 vaspId;
        bytes32 paymentIntentHash;
        bytes32 transactionReference;
        bytes32 travelRulePayloadHash;
        bytes32 messageIdHash;
    }

    /// @notice A VASP attestation together with its EIP-712 signature.
    struct SignedVaspAttestation {
        VaspAttestation attestation;
        bytes signature;
    }

    /// @notice Complete settlement input for one AgentPay payment.
    struct SettlementInput {
        PaymentIntent intent;
        bytes merchantSignature;
        bytes32 mandateHash;
        SignedVaspAttestation attestationA;
        SignedVaspAttestation attestationB;
        bytes complianceProof;
    }
}
