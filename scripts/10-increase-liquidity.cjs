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

  const before = await readPosition();
  if (before.liquidity.toString() !== "763302400" ||
      before.tickLower !== -60 || before.tickUpper !== 60) {
    throw new Error("Позиция уже изменилась. Пополнение не отправлено.");
  }

  const delta = new anchor.BN("100000000");
  const expected = before.liquidity.add(delta).toString();
  const ix = await program.methods.increaseLiquidity(
    delta, new anchor.BN(1_000_000), new anchor.BN(1_000_000)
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

  console.log("Позиция:", personalPosition.toBase58());
  console.log("Ликвидность до пополнения:", before.liquidity.toString());
  console.log("Ожидаемая ликвидность после:", expected);
  const { value } = await connection.simulateTransaction(tx, {
    commitment: "confirmed",
    sigVerify: false,
  });
  if (value.err) {
    console.log((value.logs ?? []).join("\n"));
    throw new Error("Симуляция отклонена: " + JSON.stringify(value.err));
  }
  console.log("Симуляция пополнения успешна.");

  if (!process.argv.includes("--send")) {
    console.log("Транзакция не отправлена.");
    return;
  }

  tx.sign([admin]);
  const signature = await connection.sendTransaction(tx, {
    preflightCommitment: "confirmed",
  });
  console.log("Подпись пополнения:", signature);
  const { value: confirmation } = await connection.confirmTransaction(
    { signature, ...latest }, "confirmed"
  );
  if (confirmation.err) {
    throw new Error("Пополнение отклонено: " + JSON.stringify(confirmation.err));
  }

  const after = await readPosition();
  if (after.liquidity.toString() !== expected) {
    throw new Error("Фактическая ликвидность отличается: " + after.liquidity.toString());
  }
  console.log("Пополнение подтверждено.");
  console.log("Ликвидность после пополнения:", after.liquidity.toString());
}

main().then(() => process.exit(0), error => {
  console.error(String(error.message ?? error).replace(/https?:\/\/\S+/g, "[URL скрыт]"));
  process.exit(1);
});
