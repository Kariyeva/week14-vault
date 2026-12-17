import { BN, Program } from '@coral-xyz/anchor';
import { Connection, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import cfg from './config.json';
import idl from './idl.json';
import { checkedQuote } from './math.js';

const localRpc = typeof __LOCAL_RPC__ !== 'undefined' && __LOCAL_RPC__;
export const connection = new Connection(localRpc ? new URL('/rpc', location.origin).href : 'https://api.devnet.solana.com', 'confirmed');
const programId = new PublicKey(cfg.program);
if (idl.address !== cfg.program) throw Error('IDL и адрес программы не совпадают.');
const program = new Program(idl, {connection});
const mint = new PublicKey(cfg.mint);
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, programId)[0];
export const vaultAddress = pda(Buffer.from('vault'), mint.toBuffer());
const cardAddress = user => pda(Buffer.from('user_card'),vaultAddress.toBuffer(),user.toBuffer());
const big = x => BigInt(x.toString());
export const explorer = (kind, id) => 'https://explorer.solana.com/' + kind + '/' + id + '?cluster=devnet';
let networkCheck;
function verifyNetwork() {
  return networkCheck ??= connection.getGenesisHash().then(hash => {
    if (hash !== cfg.genesis) throw Error('Операции разрешены только в Solana Devnet.');
  }).catch(e => {networkCheck = undefined; throw e;});
}
export async function getVault() {
  await verifyNetwork();
  const state = await program.account.vaultState.fetchNullable(vaultAddress);
  if (!state) return null;
  if (!state.tokenMint.equals(mint)) throw Error('У vault другой токен.');
  return {...state, decimals:6, minDeposit:big(state.minDeposit),
    totalTokens:big(state.totalTokens), totalShares:big(state.totalShares)};
}
async function tokenBalance(key) {
  if (!(await connection.getAccountInfo(key, 'confirmed'))) return 0n;
  return BigInt((await connection.getTokenAccountBalance(key, 'confirmed')).value.amount);
}
export async function getUser(user, state) {
  const base = getAssociatedTokenAddressSync(mint,user);
  const share = getAssociatedTokenAddressSync(state.shareMint,user);
  const [sol, balance, shares, card] = await Promise.all([
    connection.getBalance(user),tokenBalance(base),tokenBalance(share),
    program.account.userCard.fetchNullable(cardAddress(user))
  ]);
  return {sol, balance, shares, card:card && {shares:big(card.shares),deposited:big(card.deposited)}, base, share};
}
export async function runAction(wallet, user, kind, amount, onSent) {
  await verifyNetwork();
  const state = await getVault();
  if (!state) throw Error('Сначала подготовьте демо-vault.');
  const view = await getUser(user, state);
  if (!wallet.publicKey?.equals(user)) throw Error('Аккаунт Phantom изменился.');
  const identity = {vaultState:vaultAddress,userCard:cardAddress(user),user};
  const transaction = new Transaction();
  if (kind === 'card') {
    if (view.card) throw Error('Карточка уже создана.');
    transaction.add(await program.methods.createUserCard().accountsStrict(
      {...identity,systemProgram:SystemProgram.programId}
    ).instruction());
  } else {
    checkedQuote(kind, amount, state, view);
    const args = new BN(amount.toString());
    const accounts = {...identity, vaultTokenAccount:state.vaultTokenAccount, shareMint:state.shareMint,
      userTokenAccount:view.base,userShareAccount:view.share,tokenProgram:TOKEN_PROGRAM_ID};
    if (kind === 'deposit') {
      transaction.add(createAssociatedTokenAccountIdempotentInstruction(user,view.share,user,state.shareMint));
      transaction.add(await program.methods.deposit(args).accountsStrict({...accounts,feeWallet:state.feeWallet}).instruction());
    } else {
      transaction.add(createAssociatedTokenAccountIdempotentInstruction(user,view.base,user,mint));
      transaction.add(await program.methods.withdraw(args).accountsStrict(accounts).instruction());
    }
  }
  const block = await connection.getLatestBlockhash('confirmed');
  transaction.feePayer = user;
  transaction.recentBlockhash = block.blockhash;
  const signed = await wallet.signTransaction(transaction);
  if (!wallet.publicKey?.equals(user)) throw Error("Аккаунт Phantom изменился.");
  const signature = await connection.sendRawTransaction(signed.serialize(), {preflightCommitment:'confirmed',skipPreflight:false});
  onSent(signature);
  for (let attempt = 0; attempt < 45; attempt++) {
    const {value} = await connection.getSignatureStatus(signature, {
      searchTransactionHistory: true
    });
    if (value?.confirmationStatus === 'confirmed' || value?.confirmationStatus === 'finalized') {
      if (value.err) throw Error('Транзакция отклонена: ' + JSON.stringify(value.err));
      return signature;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw Error('Статус пока не подтверждён. Проверьте ссылку в Explorer перед повтором.');
}

export const programAddress = programId.toBase58();

export async function requireAdmin(wallet) {
  const state = await getVault();
  if (!state || !wallet?.publicKey?.equals(state.admin)) {
    throw Error('Требуется подпись администратора Vault.');
  }
  return state;
}

export async function recentActivity() {
  await verifyNetwork();
  const rows = await connection.getSignaturesForAddress(vaultAddress, {limit: 5});
  if (!rows.length) return [];
  const transactions = await connection.getParsedTransactions(rows.map(row => row.signature),
    {commitment:'confirmed', maxSupportedTransactionVersion:0}).catch(() => []);
  // Batch RPC responses may arrive out of order.
  const messages = new Map(transactions.filter(Boolean).map(({transaction}) =>
    [transaction.signatures[0], transaction.message]));
  return rows.map(row => {
    const ix = messages.get(row.signature)?.instructions.find(item =>
      item.programId.equals(programId) && item.accounts?.some(key => key.equals(vaultAddress)));
    const decoded = ix && program.coder.instruction.decode(ix.data, 'base58');
    return {...row, operation:decoded?.name, amount:decoded?.data.amount ?? decoded?.data.shares};
  });
}
