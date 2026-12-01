// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentPayTypes} from "../libraries/AgentPayTypes.sol";

/// @notice Registry of simulated VASP signing keys and compliance root snapshots.
interface IVaspRegistry {
    event VaspRegistered(bytes32 indexed vaspId, address signer, uint64 epoch);

    event VaspRevoked(bytes32 indexed vaspId, uint64 epoch);

    event VaspRootUpdated(
        bytes32 indexed vaspId,
        bytes32 customerRoot,
        uint64 epoch
    );

    error VaspNotRegistered(bytes32 vaspId);
    error VaspAlreadyRevoked(bytes32 vaspId);
    error VaspRootNotActive(bytes32 vaspId, uint64 epoch);

    /// @notice EIP-712 domain separator for VASP attestation signatures.
    /// The verifying contract for VASP attestations is this VaspRegistry.
    function EIP712_DOMAIN_SEPARATOR() external view returns (bytes32);

    function registerVasp(bytes32 vaspId, address signer) external;

    function revokeVasp(bytes32 vaspId) external;

    /// @notice Publishes a new synthetic customer Merkle root for a VASP.
    /// The customer root is a public input for the optional zero-knowledge
    /// membership proof in a later protocol version.
    function updateCustomerRoot(bytes32 vaspId, bytes32 customerRoot)
        external
        returns (uint64 epoch);

    function isVaspActive(bytes32 vaspId) external view returns (bool);

    function vaspSigner(bytes32 vaspId) external view returns (address);

    function vaspRoot(bytes32 vaspId)
        external
        view
        returns (bytes32 customerRoot, uint64 epoch, bool active);

    /// @notice Verifies the EIP-712 signature of one VASP attestation.
    function verifyAttestation(
        AgentPayTypes.VaspAttestation calldata attestation,
        bytes calldata signature
    ) external view returns (bool);
}
