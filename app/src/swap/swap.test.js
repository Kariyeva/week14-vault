
import test from "node:test";
import assert from "node:assert/strict";

import {
    toUnits,
    formatUnits,
    parseAmount,
    parseSlippage,
    getMinimumOut
} from "./swap.js";

test("converts token amounts to smallest units", () => {
    assert.equal(toUnits("5", 6), 5000000n);
    assert.equal(toUnits("0.123456", 6), 123456n);
    assert.equal(toUnits("1.5", 6), 1500000n);
});

test("formats token amounts correctly", () => {
    assert.equal(formatUnits(5000000n, 6), "5.000000");
    assert.equal(formatUnits(123456n, 6), "0.123456");
});

test("rejects invalid swap amounts", () => {
    assert.throws(() => parseAmount("0", 6));
    assert.throws(() => parseAmount("-5", 6));
    assert.throws(() => parseAmount("abc", 6));
    assert.throws(() => parseAmount("0.0000001", 6));
});

test("converts slippage into basis points", () => {
    assert.equal(parseSlippage("0"), 0n);
    assert.equal(parseSlippage("0.5"), 50n);
    assert.equal(parseSlippage("1"), 100n);
});

test("rejects invalid slippage", () => {
    assert.throws(() => parseSlippage("-1"));
    assert.throws(() => parseSlippage("100"));
    assert.throws(() => parseSlippage("0.001"));
});

test("calculates minimum output with integer rounding", () => {
    assert.equal(getMinimumOut(9898021n, 100n), 9799040n);
    assert.equal(getMinimumOut(5022900n, 50n), 4997785n);
});
