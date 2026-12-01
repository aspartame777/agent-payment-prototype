// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "./libraries/AgentPayTypes.sol";
import {AgentPayEIP712} from "./libraries/AgentPayEIP712.sol";
import {IVaspRegistry} from "./interfaces/IVaspRegistry.sol";

/// @notice Registry of simulated VASP signing keys and compliance root snapshots.
contract VaspRegistry is IVaspRegistry {
    address public owner;

    struct Vasp {
        address signer;
        bytes32 customerRoot;
        uint64 epoch;
        bool registered;
        bool revoked;
    }

    mapping(bytes32 => Vasp) private _vasps;

    modifier onlyOwner() {
        require(msg.sender == owner, "AgentPay: only owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32) {
        return AgentPayEIP712.domainSeparator("AgentPay", "1", address(this));
    }

    function registerVasp(bytes32 vaspId, address signer) external onlyOwner {
        require(vaspId != bytes32(0), "AgentPay: zero vasp id");
        require(signer != address(0), "AgentPay: zero signer");
        require(!_vasps[vaspId].registered, "AgentPay: vasp already registered");
        _vasps[vaspId] = Vasp({signer: signer, customerRoot: bytes32(0), epoch: 1, registered: true, revoked: false});
        emit VaspRegistered(vaspId, signer, 1);
    }

    function revokeVasp(bytes32 vaspId) external onlyOwner {
        Vasp storage value = _vasps[vaspId];
        if (!value.registered) revert VaspNotRegistered(vaspId);
        if (value.revoked) revert VaspAlreadyRevoked(vaspId);
        value.revoked = true;
        emit VaspRevoked(vaspId, value.epoch);
    }

    function updateCustomerRoot(bytes32 vaspId, bytes32 customerRoot)
        external
        onlyOwner
        returns (uint64 epoch)
    {
        Vasp storage value = _vasps[vaspId];
        if (!value.registered) revert VaspNotRegistered(vaspId);
        if (value.revoked) revert VaspAlreadyRevoked(vaspId);
        value.epoch += 1;
        value.customerRoot = customerRoot;
        emit VaspRootUpdated(vaspId, customerRoot, value.epoch);
        return value.epoch;
    }

    function isVaspActive(bytes32 vaspId) external view returns (bool) {
        Vasp storage value = _vasps[vaspId];
        return value.registered && !value.revoked;
    }

    function vaspSigner(bytes32 vaspId) external view returns (address) {
        return _vasps[vaspId].signer;
    }

    function vaspRoot(bytes32 vaspId)
        external
        view
        returns (bytes32 customerRoot, uint64 epoch, bool active)
    {
        Vasp storage value = _vasps[vaspId];
        return (value.customerRoot, value.epoch, value.registered && !value.revoked);
    }

    function verifyAttestation(
        AgentPayTypes.VaspAttestation calldata attestation,
        bytes calldata signature
    ) external view returns (bool) {
        Vasp storage value = _vasps[attestation.vaspId];
        if (!value.registered || value.revoked) return false;
        if (attestation.schemaVersion != AgentPayTypes.SCHEMA_VERSION) return false;
        address signer = AgentPayEIP712.verify(
            AgentPayEIP712.domainSeparator("AgentPay", "1", address(this)),
            AgentPayEIP712.hashVaspAttestation(attestation),
            signature
        );
        return signer == value.signer;
    }
}
