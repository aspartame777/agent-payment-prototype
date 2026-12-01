// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "./AgentPayTypes.sol";

/// @notice Minimal EIP-712 support for AgentPay protocol v1.
/// Implemented locally so the project does not require OpenZeppelin.
library AgentPayEIP712 {
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    bytes32 internal constant MANDATE_TYPEHASH =
        keccak256(
            "DelegationMandate(uint64 schemaVersion,address principal,address agent,address token,uint256 perTransactionLimit,uint256 dailyLimit,uint64 validFrom,uint64 validUntil,uint64 nonce,bytes32 allowlistHash,bytes32 paymentRailHash)"
        );

    bytes32 internal constant INTENT_TYPEHASH =
        keccak256(
            "PaymentIntent(uint64 schemaVersion,bytes32 invoiceId,address merchant,address payee,address token,uint256 amount,uint64 expiresAt,bytes32 resourceHash,bytes32 travelRulePayloadHash,bytes32 travelRuleProfileHash)"
        );

    bytes32 internal constant ATTESTATION_TYPEHASH =
        keccak256(
            "VaspAttestation(uint64 schemaVersion,bytes32 vaspId,bytes32 paymentIntentHash,bytes32 transactionReference,bytes32 travelRulePayloadHash,bytes32 messageIdHash)"
        );

    function domainSeparator(
        string memory name,
        string memory version,
        address verifyingContract
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                block.chainid,
                verifyingContract
            )
        );
    }

    function hashMandate(AgentPayTypes.DelegationMandate memory mandate)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                MANDATE_TYPEHASH,
                mandate.schemaVersion,
                mandate.principal,
                mandate.agent,
                mandate.token,
                mandate.perTransactionLimit,
                mandate.dailyLimit,
                mandate.validFrom,
                mandate.validUntil,
                mandate.nonce,
                mandate.allowlistHash,
                mandate.paymentRailHash
            )
        );
    }

    function hashPaymentIntent(AgentPayTypes.PaymentIntent memory intent)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                INTENT_TYPEHASH,
                intent.schemaVersion,
                intent.invoiceId,
                intent.merchant,
                intent.payee,
                intent.token,
                intent.amount,
                intent.expiresAt,
                intent.resourceHash,
                intent.travelRulePayloadHash,
                intent.travelRuleProfileHash
            )
        );
    }

    function hashVaspAttestation(AgentPayTypes.VaspAttestation memory attestation)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                ATTESTATION_TYPEHASH,
                attestation.schemaVersion,
                attestation.vaspId,
                attestation.paymentIntentHash,
                attestation.transactionReference,
                attestation.travelRulePayloadHash,
                attestation.messageIdHash
            )
        );
    }

    function verify(
        bytes32 domain,
        bytes32 structHash,
        bytes memory signature
    ) internal pure returns (address) {
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, structHash));
        return recover(digest, signature);
    }

    function recover(bytes32 digest, bytes memory signature)
        internal
        pure
        returns (address)
    {
        require(signature.length == 65, "AgentPay: invalid signature length");
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(signature, 32))
            s := mload(add(signature, 64))
            v := byte(0, mload(add(signature, 96)))
        }
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "AgentPay: invalid signature v");
        require(uint256(s) <= 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0, "AgentPay: invalid signature s");
        address signer = ecrecover(digest, v, r, s);
        require(signer != address(0), "AgentPay: invalid signature");
        return signer;
    }
}
