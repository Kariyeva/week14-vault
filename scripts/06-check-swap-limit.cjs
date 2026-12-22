
const { Connection, PublicKey } = require("@solana/web3.js");
const { formatUnits } = require("./03-quote-swap.cjs");
const { prepareSwap, simulateSwap } = require("./04-execute-swap.cjs");

async function main() {
    const connection = new Connection(
        process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
        "confirmed"
    );

    const current = await prepareSwap(
        connection,
        "1",
        "1",
        "a-to-b"
    );

    const balance = current.available;
    const decimals = current.quote.inputDecimals;
    const limit = balance / 2n;

    console.log("Баланс Vault:", formatUnits(balance, decimals));
    console.log("Лимит Swap:", formatUnits(limit, decimals));

    if (limit === 0n) {
        throw new Error("Недостаточный баланс для проверки");
    }

    const allowedAmount = formatUnits(limit, decimals);

    const allowed = await prepareSwap(
        connection,
        allowedAmount,
        "1",
        "a-to-b"
    );

    if (allowed.available !== balance) {
        throw new Error("Баланс изменился, повторите тест");
    }

    const allowedSimulation = await simulateSwap(
        connection,
        allowed.transaction
    );

    if (allowedSimulation.err) {
        console.log((allowedSimulation.logs || []).join("\n"));
        throw new Error("Обмен в пределах лимита отклонён");
    }

    console.log("PASS: обмен ровно 50% разрешён");

    const excessiveAmount = formatUnits(limit + 1n, decimals);

    const excessive = await prepareSwap(
        connection,
        excessiveAmount,
        "1",
        "a-to-b"
    );

    if (excessive.available !== balance) {
        throw new Error("Баланс изменился, повторите тест");
    }

    const excessiveSimulation = await simulateSwap(
        connection,
        excessive.transaction
    );

    const excessiveLogs = (excessiveSimulation.logs || []).join("\n");

    if (!excessiveSimulation.err ||
        !excessiveLogs.includes("SwapLimitExceeded")) {
        console.log(excessiveLogs);
        throw new Error("Проверка ограничения не пройдена");
    }

    console.log("PASS: превышение лимита отклонено");

    const otherAddress = process.argv[2];

    if (otherAddress) {
        const otherAdmin = new PublicKey(otherAddress);

        if (otherAdmin.equals(current.vault.admin)) {
            throw new Error("Для теста нужен кошелёк обычного пользователя");
        }

        const unauthorized = await prepareSwap(
            connection,
            "1",
            "1",
            "a-to-b",
            { admin: otherAdmin }
        );

        const unauthorizedSimulation = await simulateSwap(
            connection,
            unauthorized.transaction
        );

        const logs = (unauthorizedSimulation.logs || []).join("\n");

        if (!unauthorizedSimulation.err ||
            !/Unauthorized|ConstraintHasOne/i.test(logs)) {
            console.log(logs);
            throw new Error("Проверка прав доступа не пройдена");
        }

        console.log("PASS: обмен от другого пользователя отклонён");
    }

    console.log("Транзакции не отправлены.");
}

main().catch(error => {
    console.error(
        String(error.message || error)
            .replace(/https?:\/\/\S+/g, "[RPC URL]")
    );
    process.exitCode = 1;
});
