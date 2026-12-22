// Read-only integration check. No wallet or local key files are required.
import assert from "node:assert/strict";
import { Connection } from "@solana/web3.js";
import { quotePool, readSwapState, simulateSwap, swapVault, formatUnits } from "./swap.js";

const connection = new Connection("https://api.devnet.solana.com", "confirmed");
for (const [direction, amount, slippage] of [["a-to-b","5","1"], ["b-to-a","1","0.5"]]) {
    const quote = await quotePool(connection, amount, slippage, direction);
    const state = await readSwapState(connection, swapVault, quote.data);
    const { simulation } = await simulateSwap(connection, swapVault, quote, quote.data, state);
    const result = simulation.logs?.join("\n").match(
        /Vault swap: input=(\d+), output=(\d+), minimum=(\d+), to_second=(true|false)/
    );
    assert.ok(result, "Не найден результат обмена в журнале программы");
    assert.equal(BigInt(result[1]), quote.amountIn);
    assert.ok(BigInt(result[2]) >= quote.minimumOut);
    assert.equal(BigInt(result[3]), quote.minimumOut);
    assert.equal(result[4], String(direction === "a-to-b"));
    const format = value => formatUnits(value, quote.outputDecimals);
    console.log(direction, {
        amount, slippage, expected:format(quote.expectedOut),
        simulated:format(BigInt(result[2])), minimum:format(quote.minimumOut)
    });
}
