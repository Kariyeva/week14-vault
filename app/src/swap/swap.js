import BN from "bn.js";
import { Buffer } from "buffer";
import { PublicKey, ComputeBudgetProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { Program } from "@coral-xyz/anchor";
import { TOKEN_PROGRAM_ID, unpackMint, unpackAccount } from "@solana/spl-token";
import poolConfig from "../../../config/raydium-pool.json" with { type: "json" };
import config from "../config.json" with { type: "json" };
import idl from "../idl.json" with { type: "json" };


const pda = (seed, key) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), key.toBuffer()], new PublicKey(config.program)
)[0];

// Swap uses the Mint A strategy, independently of the Mint B deposit demo.
const mintAKey = new PublicKey(poolConfig.mintA);
export const swapVault = pda("vault", mintAKey);

function isForward(direction) {
    if (!["a-to-b", "b-to-a"].includes(direction)) throw new Error("Неверное направление");
    return direction === "a-to-b";
}

export function toUnits(value, decimals) {
    const text = String(value).trim().replace(",", ".");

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
    if (slippageBps < 0n || slippageBps >= 10000n) throw new Error("Недопустимый slippage");
    const minimumOut =
        expectedOut * (10000n - slippageBps) / 10000n;

    if (minimumOut <= 0n) {
        throw new Error("Слишком маленькая сумма обмена");
    }

    return minimumOut;
}

export async function readPool(connection, minContextSlot) {
    const sdk = await import("./raydium.js");

    if (idl.address !== config.program || poolConfig.network !== "devnet" ||
        await connection.getGenesisHash() !== config.genesis) {
        throw new Error("Разрешена только сеть Devnet");
    }

    const address = new PublicKey(poolConfig.poolId);
    const programId = new PublicKey(poolConfig.programId);

    const [account, rawA, rawB, feeAccount] = await connection.getMultipleAccountsInfo(
        [address, mintAKey, new PublicKey(poolConfig.mintB), new PublicKey(poolConfig.configId)],
        { commitment:"confirmed", minContextSlot }
    );

    if (!account || !account.owner.equals(programId)) {
        throw new Error("Пул не найден");
    }

    const pool = sdk.PoolInfoLayout.decode(account.data);

    if (!pool.mintA.equals(mintAKey) || pool.mintB.toBase58() !== poolConfig.mintB ||
        pool.configId.toBase58() !== poolConfig.configId ||
        pool.observationId.toBase58() !== poolConfig.accounts.observationId ||
        pool.vaultA.toBase58() !== poolConfig.accounts.mintAVault ||
        pool.vaultB.toBase58() !== poolConfig.accounts.mintBVault ||
        pool.tickSpacing !== poolConfig.tickSpacing) {
        throw new Error("Адреса или параметры пула не совпадают с конфигурацией Raydium");
    }

    const mintA = unpackMint(pool.mintA, rawA);
    const mintB = unpackMint(pool.mintB, rawB);
    if (mintA.decimals !== poolConfig.accounts.mintA.decimals ||
        mintB.decimals !== poolConfig.accounts.mintB.decimals)
        throw new Error("Точность токенов пула не совпадает с конфигурацией");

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

export async function quotePool(connection, amount, slippage, direction) {
    const aToB = isForward(direction);

    const slippageBps = parseSlippage(slippage);
    const data = await readPool(connection);

    if (data.pool.liquidity.isZero()) {
        throw new Error("В пуле нет активной ликвидности");
    }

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
        slippageBps,
        minimumOut: getMinimumOut(expectedOut, slippageBps),
        inputDecimals,
        outputDecimals,
        tickArrays: quote.remainingAccounts
    };
}

export async function readSwapState(connection, vaultAddress, data, minContextSlot) {
    if (!swapVault.equals(vaultAddress)) throw new Error("Для Swap нужен Vault токена Mint A");

    const program = new Program(idl, { connection });
    const strategyAddress = pda("strategy", vaultAddress);
    const accountA = pda("vault_tokens", mintAKey);
    const accountB = pda("vault_second", vaultAddress);
    const { value, context } = await connection.getMultipleAccountsInfoAndContext(
        [vaultAddress, strategyAddress, accountA, accountB],
        { commitment:"confirmed", minContextSlot }
    );
    function decode(info, name) {
        if (!info?.owner.equals(program.programId)) throw new Error("Не найден аккаунт " + name);
        return program.coder.accounts.decode(name, info.data);
    }
    const vault = decode(value[0], "vaultState");
    const strategy = decode(value[1], "swapStrategy");
    if (!vault.tokenMint.equals(data.pool.mintA) || !vault.vaultTokenAccount.equals(accountA) ||
        !strategy.vault.equals(vaultAddress) || !strategy.pool.equals(data.address) ||
        !strategy.secondMint.equals(data.pool.mintB) || !strategy.secondAccount.equals(accountB)) {
        throw new Error("Аккаунты Vault и Swap-стратегии не совпадают с пулом");
    }
    const balances = [accountA, accountB].map((address, i) => {
        const token = unpackAccount(address, value[2+i]);
        if (!token.owner.equals(vaultAddress) || !token.mint.equals(i ? strategy.secondMint : vault.tokenMint))
            throw new Error("Неверный владелец или mint счёта Vault");
        return token.amount;
    });
    return { program, vault, strategy, strategyAddress, balances, slot:context.slot };
}

export function validateInput(direction, amountIn, balances) {
    const forward = isForward(direction);
    const available = balances[forward ? 0 : 1];
    if (amountIn <= 0n || amountIn > available) throw new Error("Недостаточный баланс Vault");
    if (forward && amountIn > available / 2n) throw new Error("Превышен лимит обмена 50%");
}

export function assertFresh(quote) {
    if (!Number.isFinite(quote.createdAt) || Date.now() - quote.createdAt >= 60000)
        throw new Error("Расчёт устарел. Рассчитайте обмен заново");
}

export function requireSwapAdmin(wallet, vault) {
    if (!wallet?.isPhantom || !wallet.publicKey?.equals(vault.admin))
        throw new Error("Подключите Phantom администратора Swap Vault");
    if (vault.paused) throw new Error("Vault на паузе");
    if (!vault.positionNftMint.equals(PublicKey.default))
        throw new Error("Для отправки сначала закройте CLMM-позицию");
}

// Only the unsigned simulation is allowed while a CLMM position is open.
export async function simulateSwap(connection, vaultAddress, quote, data, state) {
    const { program, vault, strategy, strategyAddress } = state;
    assertFresh(quote);
    if (vault.paused) throw new Error("Vault на паузе");
    validateInput(quote.direction, quote.amountIn, state.balances);
    if (quote.minimumOut !== getMinimumOut(quote.expectedOut, quote.slippageBps))
        throw new Error("Минимальный выход не совпадает с расчётом");
    const aToB = isForward(quote.direction);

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
        admin: vault.admin,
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
            payerKey: vault.admin,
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
            minContextSlot: state.slot,
            commitment: "confirmed"
        }
    );

    if (simulation.value.err) {
        const reason = simulation.value.logs?.find(line => line.includes("Error Message:"));
        throw new Error("Симуляция отклонена. " + (reason || JSON.stringify(simulation.value.err)));
    }
    return { transaction, block, simulation:simulation.value };
}

export async function signSwap(transaction, quote, vault, authorize) {
    assertFresh(quote);
    const { wallet } = await authorize();
    requireSwapAdmin(wallet, vault);
    const message = Buffer.from(transaction.message.serialize());
    const signed = await wallet.signTransaction(transaction);
    requireSwapAdmin((await authorize()).wallet, vault);
    assertFresh(quote);
    if (!message.equals(Buffer.from(signed.message.serialize())) || !signed.signatures[0]?.some(Boolean))
        throw new Error("Phantom не подтвердил исходную транзакцию");
    return signed;
}

async function executeSwap(connection, vaultAddress, quote, authorize, onSent) {
    assertFresh(quote);
    const data = await readPool(connection);
    const state = await readSwapState(connection, vaultAddress, data);
    requireSwapAdmin((await authorize()).wallet, state.vault);
    const { transaction, block } = await simulateSwap(connection, vaultAddress, quote, data, state);
    const signed = await signSwap(transaction, quote, state.vault, authorize);
    const latest = await readSwapState(connection, vaultAddress, data, state.slot);
    requireSwapAdmin((await authorize()).wallet, latest.vault);
    validateInput(quote.direction, quote.amountIn, latest.balances);
    assertFresh(quote);
    const signature = await connection.sendRawTransaction(signed.serialize(), {
        skipPreflight:false, preflightCommitment:"confirmed", minContextSlot:latest.slot
    });
    onSent(signature);
    // The local Devnet proxy supports HTTP, without a WebSocket endpoint.
    for (let i = 0; i < 45; i++) {
        const { value } = await connection.getSignatureStatus(signature, {searchTransactionHistory:true});
        if (value?.err) throw new Error("Swap отклонён программой. " + JSON.stringify(value.err));
        if (["confirmed","finalized"].includes(value?.confirmationStatus)) return value.slot;
        if (!value && i % 5 === 0 && await connection.getBlockHeight("confirmed") > block.lastValidBlockHeight) break;
        await new Promise(resolve => setTimeout(resolve,2000));
    }
    throw new Error("Нет подтверждения. Перед повтором проверьте Explorer");
}

export function mountSwap(root, { connection, vaultAddress, authorize, refresh }) {
    void import("./swap.css");

    root.innerHTML = `
        <div class="swap-module">
            <div class="swap-details">
                <div>Vault стратегии · Mint A <a data-vault target="_blank" rel="noopener"></a></div>
                <div>Пул Raydium <a data-pool target="_blank" rel="noopener"></a></div>
                <div>Администратор <span data-admin>—</span></div>
                <div data-access></div>
            </div>
            <div class="swap-pool">
                <div>
                    <span>Цена B за A</span>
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

            <div class="swap-pool">
                <div><span>Баланс Mint A</span><strong data-balance-a>—</strong></div>
                <div><span>Баланс Mint B</span><strong data-balance-b>—</strong></div>
                <div><span>Лимит A → B · 50%</span><strong data-limit>—</strong></div>
            </div>
            <form class="swap-form" novalidate>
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
                        name="amount" maxlength="28"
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
                    Рассчитать и проверить в Devnet
                </button>

                <button type="button" data-swap disabled>
                    Обменять через Phantom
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

    for (const [selector,key] of [["[data-vault]",vaultAddress], ["[data-pool]",poolConfig.poolId]]) {
        const link = root.querySelector(selector);
        link.textContent = key.toString();
        link.href = "https://explorer.solana.com/address/" + key + "?cluster=devnet";
    }

    let disposed = false;
    let snapshot;
    let wallet;
    let expiration;
    let loadVersion = 0;
    let busy = false;
    let version = 0;
    let currentQuote = null;

    function status(message, error = false) {
        statusElement.textContent = message;
        statusElement.classList.toggle("error", error);
    }

    function errorText(error) {
        if (/429|Too Many Requests/i.test(error?.message))
            return "Devnet временно ограничил запросы. Подождите и повторите расчёт.";
        if (error?.code === 4001 || /user rejected/i.test(error?.message))
            return "Подпись отменена в Phantom";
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

    function updateAccess(connected) {
        wallet = connected;
        const vault = snapshot?.vault;
        const access = root.querySelector("[data-access]");
        swapButton.disabled = true;
        if (!vault) {
            access.textContent = "Данные Vault недоступны";
            return;
        }
        if (vault.paused) {
            access.textContent = "Vault на паузе";
        } else if (!vault.positionNftMint.equals(PublicKey.default)) {
            access.textContent = "Открыта CLMM-позиция. Доступна симуляция. Для отправки сначала закройте позицию.";
        } else if (!wallet?.isPhantom || !wallet.publicKey?.equals(vault.admin)) {
            access.textContent = "Только расчёт. Для отправки подключите Phantom администратора Swap Vault.";
        } else {
            access.textContent = "Администратор Swap Vault";
            swapButton.disabled = busy || !currentQuote;
        }
    }

    function showState(data, state) {
        snapshot = state;
        showPool(data);
        root.querySelector("[data-admin]").textContent = state.vault.admin.toBase58();
        root.querySelector("[data-balance-a]").textContent = formatUnits(state.balances[0], data.mintA.decimals);
        root.querySelector("[data-balance-b]").textContent = formatUnits(state.balances[1], data.mintB.decimals);
        root.querySelector("[data-limit]").textContent = formatUnits(state.balances[0] / 2n, data.mintA.decimals);
        updateAccess(wallet);
    }

    async function reload(minContextSlot) {
        const request = ++loadVersion;
        try {
            const data = await readPool(connection, minContextSlot);
            const state = await readSwapState(connection, vaultAddress, data, minContextSlot);
            if (!disposed && request === loadVersion) showState(data,state);
        } catch (error) {
            if (disposed || request !== loadVersion) return;
            snapshot = null;
            updateAccess(wallet);
            throw error;
        }
    }

    function clearQuote() {
        if (busy) return;

        clearTimeout(expiration);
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

        if (busy || quoteButton.disabled) return;

        clearTimeout(expiration);
        const request = ++version;

        currentQuote = null;
        swapButton.disabled = true;
        quoteButton.disabled = true;

        expectedElement.textContent = "—";
        minimumElement.textContent = "—";

        txLink.hidden = true;
        status("Рассчитываем обмен...");

        try {
            const direction = form.elements.direction.value;
            parseSlippage(form.elements.slippage.value);
            const decimals = direction === "a-to-b" ? poolConfig.accounts.mintA.decimals : poolConfig.accounts.mintB.decimals;
            const input = parseAmount(form.elements.amount.value, decimals);
            if (snapshot) validateInput(direction, input, snapshot.balances);
            const quote = await quotePool(
                connection,
                form.elements.amount.value,
                form.elements.slippage.value,
                form.elements.direction.value
            );

            if (disposed || request !== version) return;

            const state = await readSwapState(connection, vaultAddress, quote.data);
            if (disposed || request !== version) return;
            loadVersion++;
            showState(quote.data, state);
            validateInput(direction, quote.amountIn, state.balances);

            expectedElement.textContent = formatUnits(
                quote.expectedOut,
                quote.outputDecimals
            );

            minimumElement.textContent = formatUnits(
                quote.minimumOut,
                quote.outputDecimals
            );

            status("Проверяем обмен симуляцией без отправки…");
            await simulateSwap(connection, vaultAddress, quote, quote.data, state);

            if (disposed || request !== version) return;

            assertFresh(quote);
            currentQuote = quote;
            updateAccess(wallet);
            status("Симуляция успешна. Расчёт действует 60 секунд. Транзакция не отправлена.");
            expiration = setTimeout(() => {
                if (disposed || request !== version || busy) return;
                clearQuote();
                status("Расчёт устарел. Рассчитайте обмен заново.");
            }, Math.max(0, quote.createdAt + 60000 - Date.now()));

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
        if (busy || !currentQuote || swapButton.disabled) return;
        clearTimeout(expiration);

        busy = true;
        swapButton.disabled = true;
        quoteButton.disabled = true;

        for (const field of form.querySelectorAll("input, select")) {
            field.disabled = true;
        }

        let signature;
        status("Подготавливаем транзакцию...");

        try {
            const slot = await executeSwap(
                connection,
                vaultAddress,
                currentQuote,
                () => {
                    if (disposed) throw new Error("Панель Swap закрыта");
                    return authorize();
                },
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
                await Promise.all([refresh(slot),reload(slot)]);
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

    function refreshPanel(minContextSlot) {
        if (busy || disposed || location.hash !== "#admin") return;
        clearQuote();
        return reload(minContextSlot).catch(error => status(errorText(error), true));
    }
    const manualRefresh = () => refreshPanel();
    const refreshButton = document.getElementById("refresh");
    refreshButton?.addEventListener("click", manualRefresh);
    window.addEventListener("hashchange", manualRefresh);
    refreshPanel();

    const dispose = () => {
        clearTimeout(expiration);
        refreshButton?.removeEventListener("click", manualRefresh);
        window.removeEventListener("hashchange", manualRefresh);
        disposed = true;
        version++;

        form.removeEventListener("submit", calculate);
        form.removeEventListener("input", clearQuote);
        swapButton.removeEventListener("click", submitSwap);
    };
    dispose.updateAccess = updateAccess;
    dispose.reload = refreshPanel;
    return dispose;
}
