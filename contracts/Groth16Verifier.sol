// SPDX-License-Identifier: GPL-3.0
/*
    Copyright 2021 0KIMS association.

    This file is generated with [snarkJS](https://github.com/iden3/snarkjs).

    snarkJS is a free software: you can redistribute it and/or modify it
    under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    snarkJS is distributed in the hope that it will be useful, but WITHOUT
    ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
    or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public
    License for more details.

    You should have received a copy of the GNU General Public License
    along with snarkJS. If not, see <https://www.gnu.org/licenses/>.
*/

pragma solidity >=0.7.0 <0.9.0;

contract Groth16Verifier {
    // Scalar field size
    uint256 constant r    = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    // Base field size
    uint256 constant q   = 21888242871839275222246405745257275088696311157297823662689037894645226208583;

    // Verification Key data
    uint256 constant alphax  = 2958179253660999507518406968090887678845895092243670978547471817232822806803;
    uint256 constant alphay  = 18677755568740216246211650649950004680345877816219052873037041755774151249504;
    uint256 constant betax1  = 17562643929016775785665824631207185973660774941566905795434987023798324498601;
    uint256 constant betax2  = 17625741236692352606514017484727368173639478806692340758863054092300208556757;
    uint256 constant betay1  = 21194158522496263733790968119544056016797397514535484977116872783939393788888;
    uint256 constant betay2  = 10100780390952687822880340026314614532447981131843070901213099580850804028157;
    uint256 constant gammax1 = 11559732032986387107991004021392285783925812861821192530917403151452391805634;
    uint256 constant gammax2 = 10857046999023057135944570762232829481370756359578518086990519993285655852781;
    uint256 constant gammay1 = 4082367875863433681332203403145435568316851327593401208105741076214120093531;
    uint256 constant gammay2 = 8495653923123431417604973247489272438418190587263600148770280649306958101930;
    uint256 constant deltax1 = 14680450385345051857777182242550392426959810413136961036982719997782959341256;
    uint256 constant deltax2 = 8778380371245736860189502753477265513804085373093985478981406992737960399367;
    uint256 constant deltay1 = 14598381943575450559555038521275482331915610205014344738422902768426382708649;
    uint256 constant deltay2 = 11991582690238961778327709439059575364865849463615280429678186491718292592920;


    uint256 constant IC0x = 18872586965586043241875417635833326762548656778010218412305761278622974690084;
    uint256 constant IC0y = 16965109223665602275801920109555329432079862916541164273284676112845485443164;

    uint256 constant IC1x = 9845004185521894810267632095700874685378085121506000741399991049722009212688;
    uint256 constant IC1y = 15160444666868751565058368029840698805842984317694687408392458501619910214651;

    uint256 constant IC2x = 2480516340764356047917505690296689126279709581798400438511699469029258838897;
    uint256 constant IC2y = 8325137488094385324919042228040042208789719817535453640764598236914264003631;

    uint256 constant IC3x = 13245729372835461064235559970021607140056225545660941309050838981537853118144;
    uint256 constant IC3y = 14260371050076282206003017528485832384114040055744673756282752219929645132510;

    uint256 constant IC4x = 10199574278658925298647761550325284076683745138957213596640801765788886137806;
    uint256 constant IC4y = 18796138661281524693652379825453922381336499818078994820810746463767557645015;

    uint256 constant IC5x = 8897688342953309911436421970081155595908721629728590819335086531341378101289;
    uint256 constant IC5y = 14089200872315451136680979944015047780953287137650742881457598494055895401249;

    uint256 constant IC6x = 17398682867264663912400725106434985162408186644385344583597732271394249897053;
    uint256 constant IC6y = 1091468974771435309030672820631308666361197357287527881063952055590186213412;

    uint256 constant IC7x = 5080014354167453232082658831564693708887290801012151904700360971249465183171;
    uint256 constant IC7y = 7603350116068733161857151586459297786679423351771767548124472060123168061738;

    uint256 constant IC8x = 15914107662830008674562870667520380117180825532753912079385877726860603800292;
    uint256 constant IC8y = 16671281124299531571584239521409783097778578883827772698470464640734209219625;

    uint256 constant IC9x = 15347127867202780538657168629953950228499445090709771485726333326240728002278;
    uint256 constant IC9y = 21474190179119532565629903455453123914922669495152255513621176873414536825358;

    uint256 constant IC10x = 6551941656038490580989842532818214178604804281453447774720955036889195777634;
    uint256 constant IC10y = 7376985909571721893600326243812015678309698638846204374267801143654865698034;

    uint256 constant IC11x = 9379195203550228942514498173690179478401954970930743302023583167628956344911;
    uint256 constant IC11y = 12171192940986991455128173941779155732094267355469008430291897517751264630751;

    uint256 constant IC12x = 5395537242703899071883359830356884752637752086663532880391624086801135382902;
    uint256 constant IC12y = 5311093775165497811694544100064710873062067016454316709529374765227645089538;

    uint256 constant IC13x = 1702812251062593779342444601082709017509848722321907751101465869891231319954;
    uint256 constant IC13y = 14245120874673523613259881748881603258359702024909432618340771140098144690724;


    // Memory data
    uint16 constant pVk = 0;
    uint16 constant pPairing = 128;

    uint16 constant pLastMem = 896;

    function verifyProof(uint[2] calldata _pA, uint[2][2] calldata _pB, uint[2] calldata _pC, uint[13] calldata _pubSignals) public view returns (bool) {
        assembly {
            function checkField(v) {
                if iszero(lt(v, r)) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }

            // G1 function to multiply a G1 value(x,y) to value in an address
            function g1_mulAccC(pR, x, y, s) {
                let success
                let mIn := mload(0x40)
                mstore(mIn, x)
                mstore(add(mIn, 32), y)
                mstore(add(mIn, 64), s)

                success := staticcall(sub(gas(), 2000), 7, mIn, 96, mIn, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }

                mstore(add(mIn, 64), mload(pR))
                mstore(add(mIn, 96), mload(add(pR, 32)))

                success := staticcall(sub(gas(), 2000), 6, mIn, 128, pR, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }

            function checkPairing(pA, pB, pC, pubSignals, pMem) -> isOk {
                let _pPairing := add(pMem, pPairing)
                let _pVk := add(pMem, pVk)

                mstore(_pVk, IC0x)
                mstore(add(_pVk, 32), IC0y)

                // Compute the linear combination vk_x

                g1_mulAccC(_pVk, IC1x, IC1y, calldataload(add(pubSignals, 0)))

                g1_mulAccC(_pVk, IC2x, IC2y, calldataload(add(pubSignals, 32)))

                g1_mulAccC(_pVk, IC3x, IC3y, calldataload(add(pubSignals, 64)))

                g1_mulAccC(_pVk, IC4x, IC4y, calldataload(add(pubSignals, 96)))

                g1_mulAccC(_pVk, IC5x, IC5y, calldataload(add(pubSignals, 128)))

                g1_mulAccC(_pVk, IC6x, IC6y, calldataload(add(pubSignals, 160)))

                g1_mulAccC(_pVk, IC7x, IC7y, calldataload(add(pubSignals, 192)))

                g1_mulAccC(_pVk, IC8x, IC8y, calldataload(add(pubSignals, 224)))

                g1_mulAccC(_pVk, IC9x, IC9y, calldataload(add(pubSignals, 256)))

                g1_mulAccC(_pVk, IC10x, IC10y, calldataload(add(pubSignals, 288)))

                g1_mulAccC(_pVk, IC11x, IC11y, calldataload(add(pubSignals, 320)))

                g1_mulAccC(_pVk, IC12x, IC12y, calldataload(add(pubSignals, 352)))

                g1_mulAccC(_pVk, IC13x, IC13y, calldataload(add(pubSignals, 384)))


                // -A
                mstore(_pPairing, calldataload(pA))
                mstore(add(_pPairing, 32), mod(sub(q, calldataload(add(pA, 32))), q))

                // B
                mstore(add(_pPairing, 64), calldataload(pB))
                mstore(add(_pPairing, 96), calldataload(add(pB, 32)))
                mstore(add(_pPairing, 128), calldataload(add(pB, 64)))
                mstore(add(_pPairing, 160), calldataload(add(pB, 96)))

                // alpha1
                mstore(add(_pPairing, 192), alphax)
                mstore(add(_pPairing, 224), alphay)

                // beta2
                mstore(add(_pPairing, 256), betax1)
                mstore(add(_pPairing, 288), betax2)
                mstore(add(_pPairing, 320), betay1)
                mstore(add(_pPairing, 352), betay2)

                // vk_x
                mstore(add(_pPairing, 384), mload(add(pMem, pVk)))
                mstore(add(_pPairing, 416), mload(add(pMem, add(pVk, 32))))


                // gamma2
                mstore(add(_pPairing, 448), gammax1)
                mstore(add(_pPairing, 480), gammax2)
                mstore(add(_pPairing, 512), gammay1)
                mstore(add(_pPairing, 544), gammay2)

                // C
                mstore(add(_pPairing, 576), calldataload(pC))
                mstore(add(_pPairing, 608), calldataload(add(pC, 32)))

                // delta2
                mstore(add(_pPairing, 640), deltax1)
                mstore(add(_pPairing, 672), deltax2)
                mstore(add(_pPairing, 704), deltay1)
                mstore(add(_pPairing, 736), deltay2)


                let success := staticcall(sub(gas(), 2000), 8, _pPairing, 768, _pPairing, 0x20)

                isOk := and(success, mload(_pPairing))
            }

            let pMem := mload(0x40)
            mstore(0x40, add(pMem, pLastMem))

            // Validate that all evaluations ∈ F

            checkField(calldataload(add(_pubSignals, 0)))

            checkField(calldataload(add(_pubSignals, 32)))

            checkField(calldataload(add(_pubSignals, 64)))

            checkField(calldataload(add(_pubSignals, 96)))

            checkField(calldataload(add(_pubSignals, 128)))

            checkField(calldataload(add(_pubSignals, 160)))

            checkField(calldataload(add(_pubSignals, 192)))

            checkField(calldataload(add(_pubSignals, 224)))

            checkField(calldataload(add(_pubSignals, 256)))

            checkField(calldataload(add(_pubSignals, 288)))

            checkField(calldataload(add(_pubSignals, 320)))

            checkField(calldataload(add(_pubSignals, 352)))

            checkField(calldataload(add(_pubSignals, 384)))


            // Validate all evaluations
            let isValid := checkPairing(_pA, _pB, _pC, _pubSignals, pMem)

            mstore(0, isValid)
             return(0, 0x20)
         }
     }
 }
