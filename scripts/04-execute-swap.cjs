
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const anchor = require("@coral-xyz/anchor");
const { TOKEN_PROGRAM_ID } = require("@solana/spl-token");
const { TickArrayLayout } = require("@raydium-io/raydium-sdk-v2");
const { readPool, quoteSwap, formatUnits } = require("./03-quote-swap.cjs");

const {
    Connection,
    Keypair,
    PublicKey,
    ComputeBudgetProgram,
    TransactionMessage,
    VersionedTransaction
} = anchor.web3;

const config = require("../config/raydium-pool.json");
const idl = require("../target/idl/simple_vault.json");

async function getTickArrays(connection, data, quote) {
    const keys = quote.tickArrays;
    const accounts = await connection.getMultipleAccountsInfo(keys);
    const programId = new PublicKey(config.programId);

    const width = data.pool.tickSpacing * 60;
    const currentStart = Math.floor(data.pool.tickCurrent / width) * width;
    const aToB = quote.direction === "a-to-b";

    const arrays = [];

    for (let i = 0; i < keys.length; i++) {
        const account = accounts[i];

        if (!account || !account.owner.equals(programId)) {
            throw new Error("Некорректный tick array");
        }

        const tickArray = TickArrayLayout.decode(account.data);

        if (!tickArray.poolId.equals(data.address)) {
            throw new Error("Tick array принадлежит другому пулу");
        }

        const start = tickArray.startTickIndex;

        if (aToB ? start <= currentStart : start >= currentStart) {
            arrays.push({
                address: keys[i],
                start
            });
        }
    }

    arrays.sort((a, b) => aToB
        ? b.start - a.start
        : a.start - b.start
    );

    if (!arrays.length) {
        throw new Error("Не найден подходящий tick array");
    }

    return arrays.map(item => item.address);
}

async function prepareSwap(connection, amount, slippage, direction, options = {}) {
    const quote = await quoteSwap(connection, amount, slippage, direction);
    const data = await readPool(connection);
    const program = new anchor.Program(idl, { connection });

    const pda = (seed, key) => PublicKey.findProgramAddressSync(
        [Buffer.from(seed), key.toBuffer()],
        program.programId
    )[0];

    const vaultState = pda("vault", data.pool.mintA);
    const swapStrategy = pda("strategy", vaultState);

    const vault = await program.account.vaultState.fetch(vaultState);
    const strategy = await program.account.swapStrategy.fetch(swapStrategy);

    if (!strategy.pool.equals(data.address)) {
        throw new Error("Стратегия использует другой пул");
    }

    if (!strategy.secondMint.equals(data.pool.mintB)) {
        throw new Error("Второй токен стратегии не совпадает");
    }

    const aToB = direction === "a-to-b";

    const sourceAccount = aToB
        ? vault.vaultTokenAccount
        : strategy.secondAccount;

    const balance = await connection.getTokenAccountBalance(sourceAccount);
    const available = BigInt(balance.value.amount);

    const ticks = await getTickArrays(connection, data, quote);

    const admin = options.admin || vault.admin;
    const minimumOut = options.minimumOut ?? quote.minimumOut;

    const instruction = await program.methods.swapTokens(
        new anchor.BN(quote.amountIn.toString()),
        new anchor.BN(minimumOut.toString()),
        aToB
    ).accountsStrict({
        vaultState,
        swapStrategy,
        vaultTokenAccount: vault.vaultTokenAccount,
        secondTokenAccount: strategy.secondAccount,
        poolState: data.address,
        ammConfig: data.pool.configId,
        poolVaultA: data.pool.vaultA,
        poolVaultB: data.pool.vaultB,
        observationState: data.pool.observationId,
        tickArray: ticks[0],
        admin,
        clmmProgram: new PublicKey(config.programId),
        tokenProgram: TOKEN_PROGRAM_ID
    }).remainingAccounts(
        ticks.slice(1).map(pubkey => ({
            pubkey,
            isWritable: true,
            isSigner: false
        }))
    ).instruction();

    const block = await connection.getLatestBlockhash("confirmed");

    const transaction = new VersionedTransaction(
        new TransactionMessage({
            payerKey: admin,
            recentBlockhash: block.blockhash,
            instructions: [
                ComputeBudgetProgram.setComputeUnitLimit({
                    units: 600000
                }),
                instruction
            ]
        }).compileToV0Message()
    );

    return {
        quote,
        vault,
        available,
        transaction,
        block,
        minimumOut
    };
}

async function simulateSwap(connection, transaction, signed = false) {
    const { value } = await connection.simulateTransaction(
        transaction,
        {
            commitment: "confirmed",
            sigVerify: signed
        }
    );

    return value;
}

async function main() {
    const args = process.argv.slice(2);
    const send = args.includes("--send");

    const [amount, slippage = "1", direction = "a-to-b"] =
        args.filter(arg => arg !== "--send");

    if (!amount) {
        throw new Error("Пример: node scripts/04-execute-swap.cjs 5 1 a-to-b");
    }

    const connection = new Connection(
        process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
        "confirmed"
    );

    const result = await prepareSwap(
        connection,
        amount,
        slippage,
        direction
    );

    const { quote, vault, available, transaction, block } = result;

    if (vault.paused) {
        throw new Error("Vault на паузе");
    }

    if (quote.amountIn > available) {
        throw new Error("Недостаточно токенов в хранилище");
    }

    if (direction === "a-to-b" && quote.amountIn > available / 2n) {
        throw new Error("Обмен превышает лимит 50%");
    }

    console.log("Администратор:", vault.admin.toBase58());
    console.log("Направление:", direction);
    console.log("Баланс:", formatUnits(available, quote.inputDecimals));
    console.log("Ожидаемый выход:", formatUnits(
        quote.expectedOut,
        quote.outputDecimals
    ));

    if (send) {
        const walletPath = process.env.ANCHOR_WALLET ||
            path.join(os.homedir(), ".config/solana/id.json");

        const wallet = Keypair.fromSecretKey(
            Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8")))
        );

        if (!wallet.publicKey.equals(vault.admin)) {
            throw new Error("Отправлять Swap может только администратор");
        }

        if (!vault.positionNftMint.equals(PublicKey.default)) {
            throw new Error("Не отправляем Swap при открытой CLMM-позиции");
        }

        transaction.sign([wallet]);
    }

    const simulation = await simulateSwap(
        connection,
        transaction,
        send
    );

    if (simulation.err) {
        console.log((simulation.logs || []).join("\n"));
        throw new Error("Симуляция Swap отклонена");
    }

    const log = (simulation.logs || []).find(
        line => line.includes("Vault swap:")
    );

    if (!log) {
        throw new Error("Результат CPI-обмена не найден");
    }

    console.log(log);
    console.log("Симуляция успешна");

    if (!send) {
        console.log("Режим симуляции без проверки подписи.");
        console.log("Транзакция в блокчейн не отправлена.");
        return;
    }

    const signature = await connection.sendTransaction(transaction, {
        skipPreflight: false
    });

    const confirmation = await connection.confirmTransaction({
        signature,
        ...block
    }, "confirmed");

    if (confirmation.value.err) {
        throw new Error("Транзакция отклонена: " + signature);
    }

    console.log("Swap выполнен");
    console.log(`https://explorer.solana.com/tx/${signature}?cluster=devnet`);
}

module.exports = {
    prepareSwap,
    simulateSwap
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
