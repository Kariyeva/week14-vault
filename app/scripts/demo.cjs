const {readFileSync} = require('node:fs');
const {homedir} = require('node:os');
const {join} = require('node:path');
const {AnchorProvider, Program, Wallet, web3} = require('@coral-xyz/anchor');
const {TOKEN_PROGRAM_ID, getMint, getAccount, getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction} = require('@solana/spl-token');
const {Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY,
  TransactionMessage, VersionedTransaction} = web3;
const cfg = require('../src/config.json');
const idl = require('../src/idl.json');
const pda = (program, seed, key) => PublicKey.findProgramAddressSync([Buffer.from(seed), key.toBuffer()], program)[0];
async function main() {
  const rpc = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
  const connection = new Connection(rpc,'confirmed');
  if (await connection.getGenesisHash() !== cfg.genesis) throw Error('Ожидалась сеть Solana Devnet.');
  if (idl.address !== cfg.program) throw Error('Адрес в IDL не совпал.');
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(
    process.env.ANCHOR_WALLET || join(homedir(),'.config/solana/id.json'),'utf8'
  ))));
  const program = new Program(idl,new AnchorProvider(connection,new Wallet(admin),{commitment:'confirmed'}));
  const mint = new PublicKey(cfg.mint);
  const mintData = await getMint(connection,mint,'confirmed');
  if (mintData.decimals !== 6) throw Error('Ожидалось 6 знаков у тестового токена.');
  const vaultState = pda(program.programId,'vault',mint);
  const vaultTokenAccount = pda(program.programId,'vault_tokens',mint);
  const shareMint = pda(program.programId,'share_mint',mint);
  const feeOwner = pda(program.programId,'week14_fee',vaultState);
  const feeWallet = getAssociatedTokenAddressSync(mint,feeOwner,true);
  const existing = await program.account.vaultState.fetchNullable(vaultState);
  const instructions = [];
  const mode = process.argv[2];
  if (mode === 'setup') {
    if (existing) {
      if (!existing.admin.equals(admin.publicKey) || !existing.feeWallet.equals(feeWallet) || existing.swapActive) {
        throw Error('Этот vault уже существует с другой конфигурацией.');
      }
      console.log('Демо-vault уже создан:',vaultState.toBase58()); return;
    }
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(admin.publicKey,feeWallet,feeOwner,mint));
    instructions.push(await program.methods.initializeVault().accountsStrict({
      vaultState,vaultTokenAccount,shareMint,tokenMint:mint,feeWallet,admin:admin.publicKey,
      tokenProgram:TOKEN_PROGRAM_ID,systemProgram:SystemProgram.programId,rent:SYSVAR_RENT_PUBKEY,
    }).instruction());
  } else if (mode === 'fund') {
    if (!existing || !existing.admin.equals(admin.publicKey)) throw Error('Сначала настройте свой демо-vault.');
    const owner = new PublicKey(process.argv[3]);
    if (owner.equals(admin.publicKey)) throw Error('Укажи адрес отдельного кошелька Phantom.');
    const source = getAssociatedTokenAddressSync(mint,admin.publicKey);
    const destination = getAssociatedTokenAddressSync(mint,owner);
    const existingToken = await connection.getAccountInfo(destination,'confirmed');
    const current = existingToken ? (await getAccount(connection,destination,'confirmed')).amount : 0n;
    if (current < 20_000_000n) {
      instructions.push(createAssociatedTokenAccountIdempotentInstruction(admin.publicKey,destination,owner,mint));
      instructions.push(createTransferCheckedInstruction(source,mint,destination,admin.publicKey,20_000_000n-current,6));
    }
    const sol = await connection.getBalance(owner,'confirmed');
    if (sol < 10_000_000) instructions.push(SystemProgram.transfer({fromPubkey:admin.publicKey,toPubkey:owner,lamports:10_000_000-sol}));
    if (!instructions.length) {console.log('На кошельке уже есть нужные тестовые балансы.'); return;}
    console.log('Получатель:',owner.toBase58(),'; целевой баланс: 20 токенов и 0.01 SOL.');
  } else throw Error('Режим: setup или fund <адрес Phantom>.');

  const latest = await connection.getLatestBlockhash('confirmed');
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey:admin.publicKey,recentBlockhash:latest.blockhash,instructions,
  }).compileToV0Message());
  const {value:simulation} = await connection.simulateTransaction(tx,{commitment:'confirmed',sigVerify:false});
  if (simulation.err) throw Error('Симуляция не прошла: '+JSON.stringify(simulation.err)+'\n'+(simulation.logs||[]).join('\n'));
  console.log('Симуляция успешна. Демо-vault:', vaultState.toBase58());
  if (!process.argv.includes('--send')) {console.log('Транзакция не отправлена.');return;}
  tx.sign([admin]);
  const signature = await connection.sendTransaction(tx,{preflightCommitment:'confirmed'});
  console.log('Подпись:',signature);
  const {value:result} = await connection.confirmTransaction({signature,...latest},'confirmed');
  if (result.err) throw Error('Ошибка транзакции: '+JSON.stringify(result.err));
  console.log('Подтверждено в Devnet:', 'https://explorer.solana.com/tx/'+signature+'?cluster=devnet');
}
main().then(()=>process.exit(0),e=> {
  console.error(String(e.message||e).replace(/https?:\/\/\S+/g,'[RPC URL]'));process.exit(1);
});
