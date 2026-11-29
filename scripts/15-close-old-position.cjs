const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const anchor = require("@coral-xyz/anchor");
const { getMint, TOKEN_PROGRAM_ID } = require("@solana/spl-token");
const { PoolInfoLayout, TickUtil } = require("@raydium-io/raydium-sdk-v2");
const { Connection, Keypair, PublicKey, ComputeBudgetProgram,
  TransactionMessage, VersionedTransaction } = anchor.web3;

async function main() {
  const rpc = process.env.SOLANA_RPC_URL;
  if (!rpc || new URL(rpc).hostname !== "devnet.helius-rpc.com") {
    throw new Error("Нужен Helius Devnet RPC");
  }

  const connection = new Connection(rpc, "confirmed");
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
    fs.readFileSync(path.join(os.homedir(), ".config/solana/id.json"), "utf8")
  )));
  const idl = require("../target/idl/simple_vault.json");
  if (idl.address !== "Cbr13rbxieZvvV29kiZVwWSSWS4QuHhFrnuuuRJiZ2kq") {
    throw new Error("Неверный адрес программы задания 12");
  }
  const program = new anchor.Program(idl, new anchor.AnchorProvider(
    connection, new anchor.Wallet(admin), { commitment: "confirmed" }
  ));
  const pool = require("../config/raydium-pool.json");
  const position = require("../config/raydium-position.json");
  if (pool.network !== "devnet" || position.poolId !== pool.poolId) {
    throw new Error("Данные пула и позиции не совпадают");
  }

  const poolState = new PublicKey(pool.poolId);
  const clmmProgram = new PublicKey(pool.programId);
  const info = await connection.getAccountInfo(poolState, "confirmed");
  if (!info || !info.owner.equals(clmmProgram)) throw new Error("Пул не найден");
  const state = PoolInfoLayout.decode(info.data);
  if (state.tickCurrent < position.tickLower ||
      state.tickCurrent >= position.tickUpper || state.liquidity.isZero()) {
    throw new Error("Цена вышла за диапазон позиции или в пуле нет активной ликвидности");
  }

  const pda = (seed, key) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), key.toBuffer()], program.programId
  )[0];
  const vaultState = pda("vault", state.mintA);
  const swapStrategy = pda("strategy", vaultState);
  const vault = await program.account.vaultState.fetch(vaultState);
  const strategy = await program.account.swapStrategy.fetch(swapStrategy);
  const mintA = await getMint(connection, state.mintA, "confirmed");
  const mintB = await getMint(connection, state.mintB, "confirmed");

  const {
    TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID,
    getAssociatedTokenAddressSync, getAccount,
  } = require("@solana/spl-token");
  const { SystemProgram, SYSVAR_RENT_PUBKEY } = anchor.web3;
  const { PersonalPositionLayout } = require("@raydium-io/raydium-sdk-v2");


  const positionNftMint = vault.positionNftMint;
  if (positionNftMint.equals(PublicKey.default)) {
    throw new Error("У vault нет открытой позиции.");
  }

  const positionNftAccount = getAssociatedTokenAddressSync(
    positionNftMint, vaultState, true, TOKEN_2022_PROGRAM_ID
  );
  const personalPosition = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), positionNftMint.toBuffer()], clmmProgram
  )[0];

  async function readPosition() {
    const raw = await connection.getAccountInfo(personalPosition, "confirmed");
    if (!raw || !raw.owner.equals(clmmProgram)) {
      throw new Error("Аккаунт позиции Raydium не найден.");
    }
    const data = PersonalPositionLayout.decode(raw.data);
    if (!data.poolId.equals(poolState) || !data.nftMint.equals(positionNftMint)) {
      throw new Error("Позиция не совпадает с данными vault.");
    }
    return data;
  }


  const { AccountLayout } = require("@solana/spl-token");
  const before = await readPosition();
  if (positionNftMint.toBase58() !== "EYkZ9U1H8Wjp6NbsUjKQe1iwySdcoQwuVcA3rdtDv1RN" ||
      before.tickLower !== -60 || before.tickUpper !== 60 ||
      before.liquidity.toString() !== "863302400" ||
      state.tickCurrent >= before.tickLower) {
    throw new Error("Старая позиция или цена изменилась. Закрытие остановлено.");
  }
  if (mintA.decimals !== 6 || mintB.decimals !== 6) {
    throw new Error("Ожидалось по 6 знаков после запятой.");
  }

  const tokenAccounts = [vault.vaultTokenAccount, strategy.secondAccount];
  const balances = () => Promise.all(tokenAccounts.map(async key =>
    (await getAccount(connection, key, "confirmed")).amount
  ));
  const format = n => `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, "0")}`;
  const first = await balances();

  const ix = await program.methods.closePosition(
    new anchor.BN(5_000_000), new anchor.BN(0)
  ).accountsStrict({
    admin: admin.publicKey,
    vaultState,
    swapStrategy,
    vaultTokenAccount: vault.vaultTokenAccount,
    vaultTokenAccountB: strategy.secondAccount,
    poolState,
    positionNftMint,
    positionNftAccount,
    personalPosition,
    tokenVault0: state.vaultA,
    tokenVault1: state.vaultB,
    tickArrayLower: new PublicKey(position.tickArrayLower),
    tickArrayUpper: new PublicKey(position.tickArrayUpper),
    vault0Mint: state.mintA,
    vault1Mint: state.mintB,
    clmmProgram,
    tokenProgram: TOKEN_PROGRAM_ID,
    tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    memoProgram: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    systemProgram: SystemProgram.programId,
  }).instruction();

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey: admin.publicKey,
    recentBlockhash: latest.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), ix,
    ],
  }).compileToV0Message());

  console.log("Закрываем позицию:", personalPosition.toBase58());
  console.log("Текущий тик:", state.tickCurrent, "| Старый диапазон: −60 → 60");
  const { value } = await connection.simulateTransaction(tx, {
    commitment: "confirmed",
    sigVerify: false,
    accounts: { encoding: "base64", addresses: tokenAccounts.map(key => key.toBase58()) },
  });
  if (value.err) {
    console.log((value.logs ?? []).join("\n"));
    throw new Error("Симуляция отклонена: " + JSON.stringify(value.err));
  }

  const simulated = value.accounts ?? [];
  if (simulated.length !== 2 || simulated.some(account => !account)) {
    throw new Error("Симуляция не вернула балансы хранилищ.");
  }
  const [gainA, gainB] = simulated.map((account, i) =>
    AccountLayout.decode(Buffer.from(account.data[0], "base64")).amount - first[i]
  );
  if (gainA < 5_000_000n || gainB < 0n) {
    throw new Error("Симуляция показала неожиданные поступления. Закрытие остановлено.");
  }
  console.log("Ожидаемое поступление в vault:", format(gainA), "Mint A и",
    format(gainB), "Mint B");
  console.log("Симуляция закрытия успешна.");

  if (!process.argv.includes("--send")) {
    console.log("Транзакция не отправлена.");
    return;
  }

  tx.sign([admin]);
  const signature = await connection.sendTransaction(tx, {
    preflightCommitment: "confirmed",
  });
  console.log("Подпись закрытия:", signature);
  const { value: confirmation } = await connection.confirmTransaction(
    { signature, ...latest }, "confirmed"
  );
  if (confirmation.err) {
    throw new Error("Закрытие отклонено: " + JSON.stringify(confirmation.err));
  }

  const [updated, oldAccount, last] = await Promise.all([
    program.account.vaultState.fetch(vaultState),
    connection.getAccountInfo(personalPosition, "confirmed"),
    balances(),
  ]);
  const [a, b] = last.map((n, i) => n - first[i]);
  if (!updated.positionNftMint.equals(PublicKey.default) || oldAccount ||
      a < 5_000_000n || b < 0n) {
    throw new Error("Транзакция подтверждена, но результаты закрытия нужно проверить.");
  }
  console.log("Старая позиция закрыта. Привязка NFT в vault очищена.");
  console.log("Вернулось в vault:", format(a), "Mint A и", format(b), "Mint B");
  console.log("Балансы vault:", format(last[0]), "Mint A и", format(last[1]), "Mint B");
}

main().then(() => process.exit(0), error => {
  console.error(String(error.message ?? error).replace(/https?:\/\/\S+/g, "[URL скрыт]"));
  process.exit(1);
});
