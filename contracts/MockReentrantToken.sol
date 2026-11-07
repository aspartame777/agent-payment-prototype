// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IPaymentRegistry {
    function payAndRecord(
        bytes32 paymentId,
        address principal,
        address recipient,
        address token,
        uint256 amount,
        bytes32 travelRuleHash,
        bytes32 authorizationIdHash
    ) external;
}

contract MockReentrantToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public registry;
    bytes32 public paymentId;
    bool public reentryBlocked;

    function configureReentry(address registry_, bytes32 paymentId_) external {
        registry = registry_;
        paymentId = paymentId_;
    }

    function mint(address account, uint256 amount) external {
        balanceOf[account] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        (bool success,) = registry.call(
            abi.encodeCall(
                IPaymentRegistry.payAndRecord,
                (paymentId, from, to, address(this), amount, bytes32(uint256(1)), bytes32(0))
            )
        );
        reentryBlocked = !success;
        require(allowance[from][msg.sender] >= amount, "allowance exceeded");
        require(balanceOf[from] >= amount, "insufficient balance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}
