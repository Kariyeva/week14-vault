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
  const owner = loadKey(path.join(os.homedir(), ".config/solana/id.json"));
  const trader = loadKey("/home/huawei/projects/solana-week7/keys/wallet1.json");
  if (owner.publicKey.toBase58() !== "GCELxq8keKXzd1Q27D9KzW5z2nw6JzLHyHH592okLfoy" ||
      trader.publicKey.toBase58() !== "Hyux1d41Cq8LBFK56NZ3hRzmqXJJNjZrxAEfqif2XU9s") {
    throw new Error("Адреса кошельков не совпали. Перевод не отправлен.");
  }

  const pool = require("../config/raydium-pool.json");
  if (pool.network !== "devnet") throw new Error("Ожидался пул Devnet.");
  const mintA = new PublicKey(pool.mintA);
  const mintB = new PublicKey(pool.mintB);
  const source = getAssociatedTokenAddressSync(mintA, owner.publicKey);
  const traderA = getAssociatedTokenAddressSync(mintA, trader.publicKey);
  const traderB = getAssociatedTokenAddressSync(mintB, trader.publicKey);

  const mint = await getMint(connection, mintA);
  const amount = 100n * 10n ** BigInt(mint.decimals);
  const balances = async () => Promise.all(
    [traderA, traderB].map(async key => {
      const info = await connection.getAccountInfo(key, "confirmed");
      return info ? (await getAccount(connection, key, "confirmed")).amount : null;
    })
  );
  const [beforeA, beforeB] = await balances();

  if (beforeA === amount && beforeB === 0n) {
    console.log("Второй кошелёк уже подготовлен: 100 Mint A и 0 Mint B.");
    return;
  }
  if ((beforeA ?? 0n) !== 0n || (beforeB ?? 0n) !== 0n) {
    throw new Error("На втором кошельке уже есть токены пула. Перевод не отправлен.");
  }
  if ((await getAccount(connection, source, "confirmed")).amount < amount) {
    throw new Error("На основном кошельке меньше 100 Mint A.");
  }

  const transaction = new Transaction({ feePayer: trader.publicKey }).add(
    createAssociatedTokenAccountIdempotentInstruction(
      trader.publicKey, traderA, trader.publicKey, mintA
    ),
    createAssociatedTokenAccountIdempotentInstruction(
      trader.publicKey, traderB, trader.publicKey, mintB
    ),
    createTransferCheckedInstruction(
      source, mintA, traderA, owner.publicKey, amount, mint.decimals
    )
  );
  const signature = await sendAndConfirmTransaction(
    connection, transaction, [trader, owner],
    { commitment: "confirmed", preflightCommitment: "confirmed" }
  );
  console.log("Подпись перевода:", signature);
  const [afterA, afterB] = await balances();
  if (afterA !== amount || afterB !== 0n) {
    throw new Error("Перевод подтверждён, но балансы отличаются от ожидаемых.");
  }
  console.log("Второй кошелёк:", trader.publicKey.toBase58());
  console.log("Баланс: 100 Mint A и 0 Mint B");
}

main().then(() => process.exit(0), error => {
  console.error(String(error.message ?? error).replace(/https?:\/\/\S+/g, "[URL скрыт]"));
  process.exit(1);
});
