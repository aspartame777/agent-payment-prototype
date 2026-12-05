pragma circom 2.1.6;
include "poseidon.circom";
include "bitify.circom";

// Ordered private openings and authentication paths for two 16-customer registries.
template Compliance() {
    signal input context[13];
    signal input opening[2][6];
    signal input sibling[2][4];
    signal input direction[2][4];
    component leaf[2];
    component branch[2][4];
    signal node[2][5];
    signal left[2][4];
    for (var p = 0; p < 2; p++) {
        leaf[p] = Poseidon(6);
        for (var j = 0; j < 6; j++) leaf[p].inputs[j] <== opening[p][j];
        node[p][0] <== leaf[p].out;
        context[6+p] === node[p][0];
        for (var i = 0; i < 4; i++) {
            direction[p][i] * (direction[p][i]-1) === 0;
            left[p][i] <== node[p][i] + direction[p][i]*(sibling[p][i]-node[p][i]);
            branch[p][i] = Poseidon(2);
            branch[p][i].inputs[0] <== left[p][i];
            branch[p][i].inputs[1] <== sibling[p][i]+node[p][i]-left[p][i];
            node[p][i+1] <== branch[p][i].out;
        }
        node[p][4] === context[8+p];
    }
    // Range constraints bind each public settlement field to this proof.
    var widths[6] = [128,128,128,128,252,160];
    component ranges[6];
    for (var k = 0; k < 6; k++) {
        ranges[k] = Num2Bits(widths[k]);
        ranges[k].in <== context[k];
    }
    component epoch[2];
    for (var i = 0; i < 2; i++) {
        epoch[i] = Num2Bits(64);
        epoch[i].in <== context[10+i];
    }
    component tag = Poseidon(3);
    tag.inputs[0] <== 1;
    tag.inputs[1] <== context[2];
    tag.inputs[2] <== context[3];
    tag.out === context[12];
}
component main {public [context]} = Compliance();
