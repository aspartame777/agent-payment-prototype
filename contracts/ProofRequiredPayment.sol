// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayPayment} from "./AgentPayPayment.sol";
import {AgentPayTypes} from "./libraries/AgentPayTypes.sol";

interface IGroth16Verifier {
    function verifyProof(uint256[2] calldata a, uint256[2][2] calldata b,
        uint256[2] calldata c, uint256[13] calldata context) external view returns (bool);
}

contract ProofRequiredPayment is AgentPayPayment {
    IGroth16Verifier public immutable verifier;
    mapping(uint256 => bool) public usedNullifier;
    mapping(bytes32 => bytes32) public paidResource;
    error InvalidComplianceProof();

    constructor(address delegation, address vasps, address verifier_) AgentPayPayment(delegation, vasps) {
        require(verifier_.code.length != 0, "Missing verifier");
        verifier = IGroth16Verifier(verifier_);
    }

    function _verifyCompliance(AgentPayTypes.SettlementInput calldata input, bytes32 intentHash,
        bytes32 paymentId) internal override {
        if (input.complianceProof.length != 22 * 32) revert InvalidComplianceProof();
        (uint256[2] memory a, uint256[2][2] memory b, uint256[2] memory c,
            uint256[13] memory x, bytes32 messageId) = abi.decode(input.complianceProof,
            (uint256[2], uint256[2][2], uint256[2], uint256[13], bytes32));
        if (x[0] != uint256(intentHash) >> 128 || x[1] != uint128(uint256(intentHash)) ||
            x[2] != uint256(paymentId) >> 128 || x[3] != uint128(uint256(paymentId)) ||
            x[4] != input.intent.amount || x[5] != uint160(input.intent.token)) revert InvalidComplianceProof();
        bytes32 binding = keccak256(abi.encode(messageId, x[6], x[7]));
        if (input.attestationA.attestation.messageIdHash != binding ||
            input.attestationB.attestation.messageIdHash != binding) revert InvalidComplianceProof();
        _checkRoot(input.attestationA.attestation.vaspId, x[8], x[10]);
        _checkRoot(input.attestationB.attestation.vaspId, x[9], x[11]);
        if (usedNullifier[x[12]] || !verifier.verifyProof(a,b,c,x)) revert InvalidComplianceProof();
        usedNullifier[x[12]] = true;
        paidResource[paymentId] = input.intent.resourceHash;
    }

    function _checkRoot(bytes32 vaspId, uint256 expected, uint256 epoch) private view {
        (bytes32 root, uint64 current, bool active) = vaspRegistry.vaspRoot(vaspId);
        if (!active || expected == 0 || uint256(root) != expected || current != epoch) revert InvalidComplianceProof();
    }
}
