
const { Connection } = require("@solana/web3.js");
const { quoteSwap } = require("./03-quote-swap.cjs");
const { prepareSwap, simulateSwap } = require("./04-execute-swap.cjs");

async function main() {
    const connection = new Connection(
        process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
        "confirmed"
    );

    const amount = "5";
    const direction = "a-to-b";

    const quote = await quoteSwap(connection, amount, "1", direction);

    const minimumOut = quote.expectedOut * 2n;

    console.log("Ожидаемый выход:", quote.expectedOut.toString());
    console.log("Завышенный минимум:", minimumOut.toString());

    const result = await prepareSwap(
        connection,
        amount,
        "1",
        direction,
        { minimumOut }
    );

    if (minimumOut <= result.quote.expectedOut) {
        throw new Error("Цена изменилась, повторите тест");
    }

    const simulation = await simulateSwap(
        connection,
        result.transaction
    );

    const logs = (simulation.logs || []).join("\n");

    if (!simulation.err) {
        throw new Error("Тест не пройден: обмен не был отклонён");
    }

    if (!/TooLittleOutput|SlippageExceeded/i.test(logs)) {
        console.log(logs);
        throw new Error("Обмен отклонён по другой причине");
    }

    console.log("PASS: обмен отклонён из-за slippage");
    console.log("Транзакция не отправлена.");
}

main().catch(error => {
    console.error(
        String(error.message || error)
            .replace(/https?:\/\/\S+/g, "[RPC URL]")
    );
    process.exitCode = 1;
});
