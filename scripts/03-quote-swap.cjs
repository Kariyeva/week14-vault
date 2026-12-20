
const BN = require("bn.js");
const { Connection, PublicKey } = require("@solana/web3.js");
const { getMint } = require("@solana/spl-token");
const {
    Raydium,
    PoolUtils,
    PoolInfoLayout,
    ClmmConfigLayout,
    TickArrayBitmapExtensionLayout,
    getPdaExBitmapAccount,
    TickUtil
} = require("@raydium-io/raydium-sdk-v2");

const config = require("../config/raydium-pool.json");
const { genesis } = require("../app/src/config.json");

function toUnits(value, decimals) {
    const text = String(value).trim();

    if (!/^\d+(\.\d+)?$/.test(text)) {
        throw new Error("Введите корректное число");
    }

    const [whole, fraction = ""] = text.split(".");

    if (fraction.length > decimals) {
        throw new Error(`Допустимо не более ${decimals} знаков после точки`);
    }

    return BigInt(whole + fraction.padEnd(decimals, "0"));
}

function formatUnits(amount, decimals) {
    if (decimals === 0) return amount.toString();

    const text = amount.toString().padStart(decimals + 1, "0");

    return text.slice(0, -decimals) + "." + text.slice(-decimals);
}

async function readPool(connection) {
    if (await connection.getGenesisHash() !== genesis) {
        throw new Error("Разрешена только сеть Devnet");
    }

    const address = new PublicKey(config.poolId);
    const programId = new PublicKey(config.programId);

    const account = await connection.getAccountInfo(address);

    if (!account || !account.owner.equals(programId)) {
        throw new Error("Пул Raydium не найден");
    }

    const pool = PoolInfoLayout.decode(account.data);

    const [mintA, mintB, feeAccount] = await Promise.all([
        getMint(connection, pool.mintA),
        getMint(connection, pool.mintB),
        connection.getAccountInfo(pool.configId)
    ]);

    if (!feeAccount || !feeAccount.owner.equals(programId)) {
        throw new Error("Конфигурация пула не найдена");
    }

    const feeConfig = ClmmConfigLayout.decode(feeAccount.data);

    const price = TickUtil.sqrtPriceX64ToPrice(
        pool.sqrtPriceX64,
        mintA.decimals,
        mintB.decimals
    );

    return {
        address,
        pool,
        mintA,
        mintB,
        price,
        feeConfig
    };
}

async function showPool(connection) {
    const data = await readPool(connection);

    console.log("Сеть: Devnet");
    console.log("Пул:", data.address.toBase58());
    console.log("Токен A:", data.pool.mintA.toBase58());
    console.log("Токен B:", data.pool.mintB.toBase58());
    console.log("Цена:", data.price.toString());
    console.log("Текущий tick:", data.pool.tickCurrent);
    console.log("Шаг tick:", data.pool.tickSpacing);
    console.log("Комиссия:", Number(data.feeConfig.tradeFeeRate) / 10000 + "%");
    console.log("Ликвидность:", data.pool.liquidity.toString());
}

async function quoteSwap(connection, amount, slippage, direction) {
    if (!["a-to-b", "b-to-a"].includes(direction)) {
        throw new Error("Направление: a-to-b или b-to-a");
    }

    const slippageBps = toUnits(slippage, 2);

    if (slippageBps >= 10000n) {
        throw new Error("Slippage должен быть меньше 100%");
    }

    const data = await readPool(connection);

    if (data.pool.liquidity.isZero()) {
        throw new Error("В пуле нет активной ликвидности");
    }

    const aToB = direction === "a-to-b";

    const inputDecimals = aToB
        ? data.mintA.decimals
        : data.mintB.decimals;

    const outputDecimals = aToB
        ? data.mintB.decimals
        : data.mintA.decimals;

    const amountIn = toUnits(amount, inputDecimals);

    if (amountIn <= 0n || amountIn > 18446744073709551615n) {
        throw new Error("Недопустимая сумма обмена");
    }

    const raydium = await Raydium.load({
        connection,
        cluster: "devnet",
        disableFeatureCheck: true,
        disableLoadToken: true
    });

    const {
        poolInfo,
        computePoolInfo,
        tickData
    } = await raydium.clmm.getPoolInfoFromRpc(config.poolId);

    const ticks = tickData[config.poolId];

    if (!ticks) {
        throw new Error("Не удалось загрузить tick arrays");
    }

    const bitmapAddress = getPdaExBitmapAccount(
        new PublicKey(config.programId),
        data.address
    ).publicKey;

    const bitmapAccount = await connection.getAccountInfo(bitmapAddress);

    if (!bitmapAccount || !bitmapAccount.owner.equals(
        new PublicKey(config.programId)
    )) {
        throw new Error("Bitmap пула не найден");
    }

    const bitmap = TickArrayBitmapExtensionLayout.decode(
        bitmapAccount.data
    );

    const quote = PoolUtils.computeAmountOutFormat({
        poolInfo: computePoolInfo,
        tickarrayBitmapExtension: bitmap,
        tickArrayCache: ticks,
        amountIn: new BN(amountIn.toString()),
        tokenOut: aToB ? poolInfo.mintB : poolInfo.mintA,
        slippage: 0,
        epochInfo: await connection.getEpochInfo(),
        blockTimestamp: Math.floor(Date.now() / 1000),
        catchLiquidityInsufficient: true
    });

    if (quote.allTrade === false) {
        throw new Error("Недостаточно ликвидности для полной суммы");
    }

    const expectedOut = BigInt(
        quote.amountOut.amount.raw.toString()
    );

    const minimumOut =
        expectedOut * (10000n - slippageBps) / 10000n;

    if (expectedOut <= 0n || minimumOut <= 0n) {
        throw new Error("Слишком маленькая сумма обмена");
    }

    return {
        direction,
        amountIn,
        expectedOut,
        minimumOut,
        inputDecimals,
        outputDecimals,
        slippageBps,
        price: data.price.toString(),
        tickArrays: quote.remainingAccounts
    };
}

async function main() {
    const connection = new Connection(
        process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
        "confirmed"
    );

    const [amount, slippage = "1", direction = "a-to-b"] =
        process.argv.slice(2);

    if (amount === "--pool") {
        await showPool(connection);
        return;
    }

    if (!amount) {
        console.log("Пример: node scripts/03-quote-swap.cjs 10 1 a-to-b");
        return;
    }

    const quote = await quoteSwap(
        connection,
        amount,
        slippage,
        direction
    );

    console.log("\nНаправление:", quote.direction);
    console.log("Текущая цена:", quote.price);
    console.log("Вход:", formatUnits(quote.amountIn, quote.inputDecimals));
    console.log("Slippage:", slippage + "%");

    console.log(
        "Ожидаемый выход:",
        formatUnits(quote.expectedOut, quote.outputDecimals)
    );

    console.log(
        "Минимальный выход:",
        formatUnits(quote.minimumOut, quote.outputDecimals)
    );

    console.log("Транзакция не отправлена.");
}

module.exports = {
    toUnits,
    formatUnits,
    readPool,
    quoteSwap
};

if (require.main === module) {
    main().then(
        () => process.exit(0),
        error => {
            console.error(
                String(error.message || error)
                    .replace(/https?:\/\/\S+/g, "[RPC URL]")
            );
            process.exit(1);
        }
    );
}
