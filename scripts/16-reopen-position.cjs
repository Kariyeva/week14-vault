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

  if (!vault.positionNftMint.equals(PublicKey.default)) {
    throw new Error("У vault уже есть позиция: " + vault.positionNftMint.toBase58());
  }

  // Диапазон и лимиты можно задать из панели CLMM на странице администратора:
  // TICK_LOWER, TICK_UPPER (тики) и AMOUNT_A_MAX, AMOUNT_B_MAX (минимальные единицы).
  const envInt = (name, fallback) => {
    const text = process.env[name];
    if (text === undefined || text === "") return fallback;
    if (!/^-?\d+$/.test(text)) throw new Error(name + " должен быть целым числом");
    return Number(text);
  };
  const envAmount = (name, fallback) => {
    const text = process.env[name];
    if (text === undefined || text === "") return fallback;
    if (!/^\d+$/.test(text) || BigInt(text) > 2n ** 64n - 1n) {
      throw new Error(name + " должен быть целым числом в минимальных единицах");
    }
    return BigInt(text);
  };
  const lower = envInt("TICK_LOWER", -120);
  const upper = envInt("TICK_UPPER", 0);
  const amountAMax = envAmount("AMOUNT_A_MAX", 3_000_000n);
  const amountBMax = envAmount("AMOUNT_B_MAX", 5_000_000n);
  const arraySpan = pool.tickSpacing * 60;
  const arrayStart = tick => Math.floor(tick / arraySpan) * arraySpan;
  if (lower >= upper || lower % pool.tickSpacing || upper % pool.tickSpacing) {
    throw new Error("Тики должны идти по возрастанию и делиться на " + pool.tickSpacing);
  }
  if (arrayStart(lower) !== arrayStart(position.tickLower) ||
      arrayStart(upper) !== arrayStart(position.tickUpper)) {
    throw new Error("Диапазон вне подготовленных массивов тиков " +
      arrayStart(position.tickLower) + " и " + arrayStart(position.tickUpper));
  }
  if (amountAMax === 0n && amountBMax === 0n) {
    throw new Error("Нужен лимит хотя бы для одного токена");
  }
  if (state.tickCurrent < lower || state.tickCurrent >= upper) {
    throw new Error("Текущий тик вне выбранного диапазона: " + state.tickCurrent);
  }

  const tickArrayLower = new PublicKey(position.tickArrayLower);
  const tickArrayUpper = new PublicKey(position.tickArrayUpper);
  const arrays = await connection.getMultipleAccountsInfo(
    [tickArrayLower, tickArrayUpper], "confirmed"
  );
  if (arrays.some(account => !account || !account.owner.equals(clmmProgram))) {
    throw new Error("Существующие массивы тиков не найдены.");
  }

  const nft = Keypair.generate();
  const positionNftAccount = getAssociatedTokenAddressSync(
    nft.publicKey, vaultState, true, TOKEN_2022_PROGRAM_ID
  );
  const personalPosition = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), nft.publicKey.toBuffer()], clmmProgram
  )[0];

  const ix = await program.methods.openPosition(
    lower, upper, arrayStart(position.tickLower), arrayStart(position.tickUpper),
    new anchor.BN(amountAMax.toString()), new anchor.BN(amountBMax.toString()), true
  ).accountsStrict({
    admin: admin.publicKey,
    vaultState,
    swapStrategy,
    vaultTokenAccount: vault.vaultTokenAccount,
    vaultTokenAccountB: strategy.secondAccount,
    poolState,
    positionNftMint: nft.publicKey,
    positionNftAccount,
    personalPosition,
    tickArrayLower,
    tickArrayUpper,
    tokenVault0: state.vaultA,
    tokenVault1: state.vaultB,
    vault0Mint: state.mintA,
    vault1Mint: state.mintB,
    clmmProgram,
    rent: SYSVAR_RENT_PUBKEY,
    systemProgram: SystemProgram.programId,
    tokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    tokenProgram2022: TOKEN_2022_PROGRAM_ID,
  }).instruction();

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey: admin.publicKey,
    recentBlockhash: latest.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), ix,
    ],
  }).compileToV0Message());

  console.log("Текущий тик:", state.tickCurrent);
  console.log("Диапазон позиции:", lower, "→", upper);
  const units = n => `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, "0")}`;
  console.log("Лимиты:", units(amountAMax), "Mint A и", units(amountBMax), "Mint B");
  const { value } = await connection.simulateTransaction(tx, {
    commitment: "confirmed",
    sigVerify: false,
  });
  if (value.err) {
    console.log((value.logs ?? []).join("\n"));
    throw new Error("Симуляция отклонена: " + JSON.stringify(value.err));
  }
  console.log("Симуляция открытия позиции успешна.");

  if (!process.argv.includes("--send")) {
    console.log("Транзакция не отправлена.");
    return;
  }

  tx.sign([admin, nft]);
  const signature = await connection.sendTransaction(tx, {
    preflightCommitment: "confirmed",
  });
  console.log("Подпись открытия:", signature);
  const { value: confirmation } = await connection.confirmTransaction(
    { signature, ...latest }, "confirmed"
  );
  if (confirmation.err) {
    throw new Error("Открытие отклонено: " + JSON.stringify(confirmation.err));
  }

  const [updated, nftAccount, rawPosition] = await Promise.all([
    program.account.vaultState.fetch(vaultState),
    getAccount(connection, positionNftAccount, "confirmed", TOKEN_2022_PROGRAM_ID),
    connection.getAccountInfo(personalPosition, "confirmed"),
  ]);
  if (!updated.positionNftMint.equals(nft.publicKey) ||
      !nftAccount.owner.equals(vaultState) || nftAccount.amount !== 1n ||
      !rawPosition || !rawPosition.owner.equals(clmmProgram)) {
    throw new Error("Транзакция подтверждена, но позицию нужно проверить.");
  }
  const opened = PersonalPositionLayout.decode(rawPosition.data);
  if (opened.liquidity.isZero() || !opened.poolId.equals(poolState) ||
      !opened.nftMint.equals(nft.publicKey) ||
      opened.tickLower !== lower || opened.tickUpper !== upper) {
    throw new Error("Ликвидность или параметры новой позиции требуют проверки.");
  }

  console.log("Новая позиция открыта:", personalPosition.toBase58());
  console.log("Подтверждённый диапазон:", opened.tickLower, "→", opened.tickUpper);
  console.log("NFT mint:", nft.publicKey.toBase58());
  console.log("Владелец NFT — vault PDA:", nftAccount.owner.toBase58());
  console.log("Ликвидность:", opened.liquidity.toString());
}

main().then(() => process.exit(0), error => {
  console.error(String(error.message ?? error).replace(/https?:\/\/\S+/g, "[URL скрыт]"));
  process.exit(1);
});
