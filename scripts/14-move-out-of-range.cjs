const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction,
} = require("@solana/web3.js");
const {
  getMint, getAccount, getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
} = require("@solana/spl-token");

const loadKey = file => Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")))
);

async function main() {
  const rpc = process.env.SOLANA_RPC_URL;
  if (!rpc || new URL(rpc).hostname !== "devnet.helius-rpc.com") {
    throw new Error("Нужен Helius Devnet RPC");
  }
  const connection = new Connection(rpc, "confirmed");
  const trader = loadKey("/home/huawei/projects/solana-week7/keys/wallet1.json");
  if (trader.publicKey.toBase58() !== "Hyux1d41Cq8LBFK56NZ3hRzmqXJJNjZrxAEfqif2XU9s") {
    throw new Error("Адреса кошельков не совпали. Перевод не отправлен.");
  }

  const pool = require("../config/raydium-pool.json");
  if (pool.network !== "devnet") throw new Error("Ожидался пул Devnet.");

  const { createHash } = require("node:crypto");
  const {
    ComputeBudgetProgram, TransactionInstruction,
    TransactionMessage, VersionedTransaction,
  } = require("@solana/web3.js");
  const { TOKEN_PROGRAM_ID } = require("@solana/spl-token");
  const { PoolInfoLayout } = require("@raydium-io/raydium-sdk-v2");

  const clmm = new PublicKey(pool.programId);
  const poolKey = new PublicKey(pool.poolId);
  const oldPosition = require("../config/raydium-position.json");
  const lowerArray = new PublicKey(oldPosition.tickArrayLower);
  const upperArray = new PublicKey(oldPosition.tickArrayUpper);
  const readPool = async () => {
    const raw = await connection.getAccountInfo(poolKey, "confirmed");
    if (!raw || !raw.owner.equals(clmm)) throw new Error("Пул не найден.");
    return PoolInfoLayout.decode(raw.data);
  };

  const state = await readPool();
  if (state.tickCurrent < -60 || state.tickCurrent >= 0) {
    throw new Error("Текущий тик не в ожидаемом диапазоне: " + state.tickCurrent);
  }
  if (state.mintA.toBase58() !== pool.mintA || state.mintB.toBase58() !== pool.mintB) {
    throw new Error("Токены пула не совпали.");
  }

  const traderA = getAssociatedTokenAddressSync(state.mintA, trader.publicKey);
  const traderB = getAssociatedTokenAddressSync(state.mintB, trader.publicKey);
  const balances = () => Promise.all([traderA, traderB].map(
    async key => (await connection.getTokenAccountBalance(key, "confirmed")).value
  ));

  const [beforeA, beforeB] = await balances();
  if (beforeA.decimals !== 6 || beforeB.decimals !== 6 ||
      beforeA.amount !== "90000000" || beforeB.amount !== "9951906") {
    throw new Error("Ожидались 90 Mint A и 9.951906 Mint B. Обмен не отправлен.");
  }

  const data = Buffer.alloc(41);
  createHash("sha256").update("global:swap").digest().copy(data, 0, 0, 8);
  data.writeBigUInt64LE(50_000_000n, 8);
  data.writeBigUInt64LE(49_000_000n, 16);
  data[40] = 1;

  const meta = (pubkey, isWritable = false, isSigner = false) =>
    ({ pubkey, isWritable, isSigner });

  const swap = new TransactionInstruction({
    programId: clmm,
    keys: [
      meta(trader.publicKey, false, true),
      meta(state.configId),
      meta(poolKey, true),
      meta(traderA, true),
      meta(traderB, true),
      meta(state.vaultA, true),
      meta(state.vaultB, true),
      meta(new PublicKey(pool.accounts.observationId), true),
      meta(TOKEN_PROGRAM_ID),
      meta(lowerArray, true),
      meta(upperArray, true),
    ],
    data,
  });

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey: trader.publicKey,
    recentBlockhash: latest.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), swap,
    ],
  }).compileToV0Message());

  const { value } = await connection.simulateTransaction(tx, {
    commitment: "confirmed",
    sigVerify: false,
    accounts: { encoding: "base64", addresses: [poolKey.toBase58()] },
  });
  if (value.err) {
    console.log((value.logs ?? []).join("\n"));
    throw new Error("Симуляция отклонена: " + JSON.stringify(value.err));
  }

  const simulatedPool = value.accounts?.[0];
  if (!simulatedPool) throw new Error("Симуляция не вернула состояние пула.");
  const simulated = PoolInfoLayout.decode(Buffer.from(simulatedPool.data[0], "base64"));
  if (simulated.tickCurrent < -120 || simulated.tickCurrent >= -60) {
    throw new Error("Ожидался тик от −120 до −61. Транзакция не отправлена.");
  }

  console.log("Второй кошелёк:", trader.publicKey.toBase58());
  console.log("Обмен 50 Mint A. Минимальный выход: 49 Mint B.");
  console.log("Тик до → после по симуляции:", state.tickCurrent, "→", simulated.tickCurrent);
  console.log("Симуляция успешна: тик ниже диапазона старой позиции.");

  if (!process.argv.includes("--send")) {
    console.log("Транзакция не отправлена.");
    return;
  }

  tx.sign([trader]);
  const signature = await connection.sendTransaction(tx, {
    preflightCommitment: "confirmed",
  });
  console.log("Подпись обмена для ребалансировки:", signature);
  const { value: confirmation } = await connection.confirmTransaction(
    { signature, ...latest }, "confirmed"
  );
  if (confirmation.err) {
    throw new Error("Обмен отклонён: " + JSON.stringify(confirmation.err));
  }

  const [[afterA, afterB], afterPool] = await Promise.all([balances(), readPool()]);
  console.log("Обмен подтверждён.");
  console.log("Баланс второго кошелька:", afterA.uiAmountString, "Mint A и",
    afterB.uiAmountString, "Mint B");
  console.log("Фактический тик после обмена:", afterPool.tickCurrent);
}

main().then(() => process.exit(0), error => {
  console.error(String(error.message ?? error).replace(/https?:\/\/\S+/g, "[URL скрыт]"));
  process.exit(1);
});
