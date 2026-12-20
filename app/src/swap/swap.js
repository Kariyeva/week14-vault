import poolConfig from "../../../config/raydium-pool.json" with { type: "json" };
import config from "../config.json" with { type: "json" };
import idl from "../idl.json" with { type: "json" };


export function toUnits(value, decimals) {
    const text = String(value).trim();

    if (!/^\d+(\.\d+)?$/.test(text)) {
        throw new Error("Введите корректное число");
    }

    const [whole, fraction = ""] = text.split(".");

    if (fraction.length > decimals) {
        throw new Error(`Максимум ${decimals} знаков после точки`);
    }

    return BigInt(whole + fraction.padEnd(decimals, "0"));
}

export function formatUnits(amount, decimals) {
    if (decimals === 0) return amount.toString();

    const text = amount.toString().padStart(decimals + 1, "0");

    return text.slice(0, -decimals) + "." + text.slice(-decimals);
}

export function parseAmount(value, decimals) {
    const amount = toUnits(value, decimals);

    if (amount <= 0n || amount > 18446744073709551615n) {
        throw new Error("Недопустимая сумма обмена");
    }

    return amount;
}

export function parseSlippage(value) {
    const bps = toUnits(value, 2);

    if (bps >= 10000n) {
        throw new Error("Slippage должен быть меньше 100%");
    }

    return bps;
}

export function getMinimumOut(expectedOut, slippageBps) {
    const minimumOut =
        expectedOut * (10000n - slippageBps) / 10000n;

    if (minimumOut <= 0n) {
        throw new Error("Слишком маленькая сумма обмена");
    }

    return minimumOut;
}

async function readPool(connection) {
    const { PublicKey } = await import("@solana/web3.js");
    const { getMint } = await import("@solana/spl-token");
    const sdk = await import("@raydium-io/raydium-sdk-v2");

    if (await connection.getGenesisHash() !== config.genesis) {
        throw new Error("Разрешена только сеть Devnet");
    }

    const address = new PublicKey(poolConfig.poolId);
    const programId = new PublicKey(poolConfig.programId);

    const account = await connection.getAccountInfo(address);

    if (!account || !account.owner.equals(programId)) {
        throw new Error("Пул не найден");
    }

    const pool = sdk.PoolInfoLayout.decode(account.data);

    const [mintA, mintB, feeAccount] = await Promise.all([
        getMint(connection, pool.mintA),
        getMint(connection, pool.mintB),
        connection.getAccountInfo(pool.configId)
    ]);

    if (!feeAccount || !feeAccount.owner.equals(programId)) {
        throw new Error("Конфигурация пула не найдена");
    }

    const feeConfig = sdk.ClmmConfigLayout.decode(feeAccount.data);

    const price = sdk.TickUtil.sqrtPriceX64ToPrice(
        pool.sqrtPriceX64,
        mintA.decimals,
        mintB.decimals
    );

    return {
        sdk,
        address,
        programId,
        pool,
        mintA,
        mintB,
        price,
        feeConfig
    };
}

async function quotePool(connection, amount, slippage, direction) {
    const { BN } = await import("@coral-xyz/anchor");

    const slippageBps = parseSlippage(slippage);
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

    const amountIn = parseAmount(amount, inputDecimals);

    const raydium = await data.sdk.Raydium.load({
        connection,
        cluster: "devnet",
        disableFeatureCheck: true,
        disableLoadToken: true
    });

    const {
        poolInfo,
        computePoolInfo,
        tickData
    } = await raydium.clmm.getPoolInfoFromRpc(poolConfig.poolId);

    const ticks = tickData[poolConfig.poolId];

    if (!ticks) {
        throw new Error("Не удалось получить tick arrays");
    }

    const bitmapAddress = data.sdk.getPdaExBitmapAccount(
        data.programId,
        data.address
    ).publicKey;

    const bitmapAccount = await connection.getAccountInfo(bitmapAddress);

    if (!bitmapAccount || !bitmapAccount.owner.equals(data.programId)) {
        throw new Error("Bitmap пула не найден");
    }

    const bitmap = data.sdk.TickArrayBitmapExtensionLayout.decode(
        bitmapAccount.data
    );

    const quote = data.sdk.PoolUtils.computeAmountOutFormat({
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
        throw new Error("Недостаточная ликвидность");
    }

    const expectedOut = BigInt(
        quote.amountOut.amount.raw.toString()
    );

    return {
        createdAt: Date.now(),
        data,
        direction,
        amountIn,
        expectedOut,
        minimumOut: getMinimumOut(expectedOut, slippageBps),
        inputDecimals,
        outputDecimals,
        tickArrays: quote.remainingAccounts
    };
}

async function readSwapState(connection, vaultAddress, data) {
    const { Program } = await import("@coral-xyz/anchor");
    const { PublicKey } = await import("@solana/web3.js");

    const program = new Program(idl, { connection });

    const vault = await program.account.vaultState.fetchNullable(
        vaultAddress
    );

    if (!vault) {
        throw new Error("Vault не найден");
    }

    if (!vault.tokenMint.equals(data.pool.mintA)) {
        throw new Error("Для Swap нужен Vault базового токена пула");
    }

    if (!program.account.swapStrategy || !program.methods.swapTokens) {
        throw new Error("Требуется актуальный IDL со Swap-инструкциями");
    }

    if (vault.paused) {
        throw new Error("Vault на паузе");
    }

    if (!vault.positionNftMint.equals(PublicKey.default)) {
        throw new Error("Сначала необходимо закрыть CLMM-позицию");
    }

    const [strategyAddress] = PublicKey.findProgramAddressSync(
        [Buffer.from("strategy"), vaultAddress.toBuffer()],
        program.programId
    );

    const strategy = await program.account.swapStrategy.fetchNullable(
        strategyAddress
    );

    if (!strategy) {
        throw new Error("Swap-стратегия не инициализирована");
    }

    if (
        !strategy.vault.equals(vaultAddress) ||
        !strategy.pool.equals(data.address) ||
        !strategy.secondMint.equals(data.pool.mintB)
    ) {
        throw new Error("Некорректная Swap-стратегия");
    }

    return {
        program,
        vault,
        strategy,
        strategyAddress
    };
}

async function executeSwap(connection, vaultAddress, quote, authorize, onSent) {
    const { BN } = await import("@coral-xyz/anchor");

    const {
        ComputeBudgetProgram,
        TransactionMessage,
        VersionedTransaction
    } = await import("@solana/web3.js");

    const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");

    if (Date.now() - quote.createdAt > 60000) {
        throw new Error("Расчёт устарел. Рассчитайте обмен заново");
    }

    const { wallet } = await authorize();

    const data = await readPool(connection);

    const {
        program,
        vault,
        strategy,
        strategyAddress
    } = await readSwapState(connection, vaultAddress, data);

    if (!wallet.publicKey?.equals(vault.admin)) {
        throw new Error("Требуется кошелёк администратора");
    }

    const aToB = quote.direction === "a-to-b";

    const sourceAccount = aToB
        ? vault.vaultTokenAccount
        : strategy.secondAccount;

    const balance = await connection.getTokenAccountBalance(sourceAccount);

    const available = BigInt(balance.value.amount);

    if (quote.amountIn > available) {
        throw new Error("Недостаточный баланс");
    }

    if (aToB && quote.amountIn > available / 2n) {
        throw new Error("Превышен лимит обмена 50%");
    }

    const accounts = await connection.getMultipleAccountsInfo(
        quote.tickArrays
    );

    const width = data.pool.tickSpacing * 60;
    const currentStart = Math.floor(data.pool.tickCurrent / width) * width;
    const ticks = [];

    for (let i = 0; i < accounts.length; i++) {
        const account = accounts[i];

        if (!account || !account.owner.equals(data.programId)) {
            throw new Error("Некорректный tick array");
        }

        const tick = data.sdk.TickArrayLayout.decode(account.data);

        if (!tick.poolId.equals(data.address)) {
            throw new Error("Tick array другого пула");
        }

        const start = tick.startTickIndex;

        if (aToB ? start <= currentStart : start >= currentStart) {
            ticks.push({
                address: quote.tickArrays[i],
                start
            });
        }
    }

    ticks.sort((a, b) => aToB
        ? b.start - a.start
        : a.start - b.start
    );

    if (!ticks.length) {
        throw new Error("Необходим новый расчёт обмена");
    }

    const instruction = await program.methods.swapTokens(
        new BN(quote.amountIn.toString()),
        new BN(quote.minimumOut.toString()),
        aToB
    ).accountsStrict({
        vaultState: vaultAddress,
        swapStrategy: strategyAddress,
        vaultTokenAccount: vault.vaultTokenAccount,
        secondTokenAccount: strategy.secondAccount,
        poolState: data.address,
        ammConfig: data.pool.configId,
        poolVaultA: data.pool.vaultA,
        poolVaultB: data.pool.vaultB,
        observationState: data.pool.observationId,
        tickArray: ticks[0].address,
        admin: wallet.publicKey,
        clmmProgram: data.programId,
        tokenProgram: TOKEN_PROGRAM_ID
    }).remainingAccounts(
        ticks.slice(1).map(tick => ({
            pubkey: tick.address,
            isWritable: true,
            isSigner: false
        }))
    ).instruction();

    const block = await connection.getLatestBlockhash("confirmed");

    const transaction = new VersionedTransaction(
        new TransactionMessage({
            payerKey: wallet.publicKey,
            recentBlockhash: block.blockhash,
            instructions: [
                ComputeBudgetProgram.setComputeUnitLimit({
                    units: 600000
                }),
                instruction
            ]
        }).compileToV0Message()
    );

    const simulation = await connection.simulateTransaction(
        transaction,
        {
            sigVerify: false,
            commitment: "confirmed"
        }
    );

    if (simulation.value.err) {
        throw new Error("Симуляция отклонена. Обновите расчёт");
    }

    if (!wallet.publicKey?.equals(vault.admin)) {
        throw new Error("Кошелёк изменился");
    }

    const signed = await wallet.signTransaction(transaction);

    if (!wallet.publicKey?.equals(vault.admin)) {
        throw new Error("Кошелёк изменился");
    }

    const signature = await connection.sendRawTransaction(
        signed.serialize(),
        {
            skipPreflight: false,
            preflightCommitment: "confirmed"
        }
    );

    onSent(signature);

    const confirmation = await connection.confirmTransaction({
        signature,
        ...block
    }, "confirmed");

    if (confirmation.value.err) {
        throw new Error("Swap отклонён программой");
    }

    return signature;
}

export function mountSwap(root, { connection, vaultAddress, authorize, refresh }) {
    void import("./swap.css");

    root.innerHTML = `
        <div class="swap-module">
            <div class="swap-pool">
                <div>
                    <span>Цена</span>
                    <strong data-price>—</strong>
                </div>
                <div>
                    <span>Комиссия</span>
                    <strong data-fee>—</strong>
                </div>
                <div>
                    <span>Текущий tick</span>
                    <strong data-tick>—</strong>
                </div>
            </div>

            <form class="swap-form">
                <label>
                    Направление
                    <select name="direction">
                        <option value="a-to-b">Mint A → Mint B</option>
                        <option value="b-to-a">Mint B → Mint A</option>
                    </select>
                </label>

                <label>
                    Сумма обмена
                    <input
                        name="amount"
                        inputmode="decimal"
                        placeholder="0.00"
                        autocomplete="off"
                    >
                </label>

                <label>
                    Slippage (%)
                    <input
                        name="slippage"
                        type="number"
                        min="0"
                        max="99.99"
                        step="0.01"
                        value="1"
                    >
                </label>

                <div class="swap-result">
                    <span>Ожидаемый выход</span>
                    <strong data-expected>—</strong>
                </div>

                <div class="swap-result">
                    <span>Минимальный выход</span>
                    <strong data-minimum>—</strong>
                </div>

                <button type="submit" class="secondary">
                    Рассчитать
                </button>

                <button type="button" data-swap disabled>
                    Обменять
                </button>

                <p class="swap-status" role="status"></p>

                <a data-tx target="_blank" rel="noopener" hidden>
                    Открыть транзакцию в Explorer
                </a>
            </form>
        </div>
    `;

    const form = root.querySelector(".swap-form");
    const quoteButton = form.querySelector('button[type="submit"]');
    const swapButton = root.querySelector("[data-swap]");
    const statusElement = root.querySelector(".swap-status");
    const expectedElement = root.querySelector("[data-expected]");
    const minimumElement = root.querySelector("[data-minimum]");
    const txLink = root.querySelector("[data-tx]");

    let disposed = false;
    let busy = false;
    let version = 0;
    let currentQuote = null;

    function status(message, error = false) {
        statusElement.textContent = message;
        statusElement.classList.toggle("error", error);
    }

    function errorText(error) {
        return String(error.message || error)
            .replace(/https?:\/\/\S+/g, "[RPC URL]");
    }

    function showPool(data) {
        root.querySelector("[data-price]").textContent =
            data.price.toFixed(6);

        root.querySelector("[data-fee]").textContent =
            Number(data.feeConfig.tradeFeeRate) / 10000 + "%";

        root.querySelector("[data-tick]").textContent =
            data.pool.tickCurrent;
    }

    function clearQuote() {
        if (busy) return;

        version++;
        currentQuote = null;

        expectedElement.textContent = "—";
        minimumElement.textContent = "—";

        quoteButton.disabled = false;
        swapButton.disabled = true;

        status("");
    }

    async function calculate(event) {
        event.preventDefault();

        if (busy) return;

        const request = ++version;

        currentQuote = null;
        swapButton.disabled = true;
        quoteButton.disabled = true;

        expectedElement.textContent = "—";
        minimumElement.textContent = "—";

        txLink.hidden = true;
        status("Рассчитываем обмен...");

        try {
            const quote = await quotePool(
                connection,
                form.elements.amount.value,
                form.elements.slippage.value,
                form.elements.direction.value
            );

            if (disposed || request !== version) return;

            showPool(quote.data);

            expectedElement.textContent = formatUnits(
                quote.expectedOut,
                quote.outputDecimals
            );

            minimumElement.textContent = formatUnits(
                quote.minimumOut,
                quote.outputDecimals
            );

            await readSwapState(connection, vaultAddress, quote.data);

            if (disposed || request !== version) return;

            currentQuote = quote;
            swapButton.disabled = false;

            status("Расчёт готов. Подтвердите обмен.");

        } catch (error) {
            if (disposed || request !== version) return;

            status(errorText(error), true);
        } finally {
            if (!disposed && request === version) {
                quoteButton.disabled = false;
            }
        }
    }

    async function submitSwap() {
        if (busy || !currentQuote) return;

        busy = true;
        swapButton.disabled = true;
        quoteButton.disabled = true;

        for (const field of form.querySelectorAll("input, select")) {
            field.disabled = true;
        }

        let signature;
        status("Подготавливаем транзакцию...");

        try {
            await executeSwap(
                connection,
                vaultAddress,
                currentQuote,
                authorize,
                sent => {
                    signature = sent;

                    if (disposed) return;

                    txLink.href =
                        `https://explorer.solana.com/tx/${sent}?cluster=devnet`;

                    txLink.hidden = false;
                    status("Ожидаем подтверждение Devnet...");
                }
            );

            if (!disposed) {
                status("Обмен подтверждён");
            }

            try {
                await refresh();
            } catch {
                if (!disposed) {
                    status("Обмен подтверждён. Обновите балансы вручную.");
                }
            }

        } catch (error) {
            if (!disposed) {
                status(
                    signature
                        ? "Проверьте транзакцию в Explorer: " + errorText(error)
                        : errorText(error),
                    true
                );
            }
        } finally {
            currentQuote = null;
            busy = false;

            if (!disposed) {
                quoteButton.disabled = false;

                for (const field of form.querySelectorAll("input, select")) {
                    field.disabled = false;
                }
            }
        }
    }

    form.addEventListener("submit", calculate);
    form.addEventListener("input", clearQuote);
    swapButton.addEventListener("click", submitSwap);

    readPool(connection).then(data => {
        if (!disposed && version === 0) {
            showPool(data);
        }
    }).catch(error => {
        if (!disposed && version === 0) {
            status(errorText(error), true);
        }
    });

    return () => {
        disposed = true;
        version++;

        form.removeEventListener("submit", calculate);
        form.removeEventListener("input", clearQuote);
        swapButton.removeEventListener("click", submitSwap);
    };
}