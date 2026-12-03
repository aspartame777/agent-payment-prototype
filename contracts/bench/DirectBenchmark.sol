// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DelegationRegistry} from "../DelegationRegistry.sol";
import {AgentPayTypes} from "../libraries/AgentPayTypes.sol";
import {IERC20Prototype} from "../AgentPayPayment.sol";

/// Only deployed by the benchmark on an isolated Hardhat chain.
contract DirectBenchmark {
    DelegationRegistry immutable registry;
    constructor(DelegationRegistry registry_) { registry = registry_; }

    function pay(bytes32 authorization, address recipient, uint256 amount, bytes32 referenceId) external {
        (AgentPayTypes.DelegationMandate memory mandate,) = registry.mandate(authorization);
        registry.consume(authorization, msg.sender, recipient, amount, referenceId);
        require(IERC20Prototype(mandate.token).transferFrom(mandate.principal, recipient, amount));
    }
}
