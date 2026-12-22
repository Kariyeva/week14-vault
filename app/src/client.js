import {programId, mint, mintB, vaultAddress, accountA, accountB, shareMint, cardAddress} from './addresses.js';
import BN from 'bn.js';
import { Program } from '@coral-xyz/anchor';
import { Connection, SystemProgram, Transaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, unpackMint, unpackAccount, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import cfg from './config.json' with {type:'json'};
import idl from './idl.json' with {type:'json'};
import { checkedQuote } from './math.js';

const localRpc = typeof __LOCAL_RPC__ !== 'undefined' && __LOCAL_RPC__;
export const connection = new Connection(localRpc ? new URL('/rpc', location.origin).href : 'https://api.devnet.solana.com', 'confirmed');
export {vaultAddress};
const program = new Program(idl, {connection});
const big = x => BigInt(x.toString());
export const explorer = (kind, id) => 'https://explorer.solana.com/' + kind + '/' + id + '?cluster=devnet';
let networkCheck;
function verifyNetwork() {
  return networkCheck ??= connection.getGenesisHash().then(hash => {
    if (hash !== cfg.genesis) throw Error('Операции разрешены только в Solana Devnet.');
  }).catch(e => {networkCheck = undefined; throw e;});
}
function tokenBalance(key, info, owner, expectedMint) {
  const token = unpackAccount(key, info);
  if (!token.owner.equals(owner) || !token.mint.equals(expectedMint) || !token.isInitialized)
    throw Error('Неверный владелец или mint токен-аккаунта.');
  return token.amount;
}
function decode(info, name) {
  if (!info.owner.equals(programId)) throw Error('Неверный владелец аккаунта Vault.');
  return program.coder.accounts.decode(name, info.data);
}
export async function getVault(minContextSlot) {
  await verifyNetwork();
  const {context,value:[info,a,b,shares,base,second]} = await connection.getMultipleAccountsInfoAndContext(
    [vaultAddress,accountA,accountB,shareMint,mint,mintB], {commitment:'confirmed',minContextSlot});
  if (!info) return null;
  const state = decode(info,'vaultState');
  const supply = unpackMint(shareMint,shares);
  if (!state.tokenMint.equals(mint) || !state.vaultTokenAccount.equals(accountA) ||
      !state.shareMint.equals(shareMint) || !supply.mintAuthority?.equals(vaultAddress) ||
      [supply,unpackMint(mint,base),unpackMint(mintB,second)].some(m => m.decimals !== 6) ||
      supply.supply !== big(state.totalShares)) throw Error('Проверьте mint, PDA и выпуск shares Vault.');
  const balanceA = tokenBalance(accountA,a,vaultAddress,mint);
  const balanceB = tokenBalance(accountB,b,vaultAddress,mintB);
  return {...state, slot:context.slot, balanceA, balanceB, decimals:6, minDeposit:big(state.minDeposit),
    totalTokens:big(state.totalTokens), totalShares:supply.supply};
}
export async function getUser(user, state) {
  const base = getAssociatedTokenAddressSync(mint,user);
  const share = getAssociatedTokenAddressSync(shareMint,user);
  const [wallet,a,s,c,fee] = await connection.getMultipleAccountsInfo(
    [user,base,share,cardAddress(user),state.feeWallet], {commitment:'confirmed',minContextSlot:state.slot});
  const card = c && decode(c,'userCard');
  if (card && (!card.owner.equals(user) || !card.vault.equals(vaultAddress)))
    throw Error('Карточка не принадлежит пользователю или Vault.');
  if (!unpackAccount(state.feeWallet,fee).mint.equals(mint) || state.feeWallet.equals(accountA))
    throw Error('Некорректный счёт комиссии Vault.');
  return {sol:wallet?.lamports ?? 0, balance:a ? tokenBalance(base,a,user,mint) : 0n,
    shares:s ? tokenBalance(share,s,user,shareMint) : 0n, base, share,
    card:card && {shares:big(card.shares),deposited:big(card.deposited)}};
}
export async function runAction(wallet, user, kind, amount, onSent) {
  await verifyNetwork();
  const state = await getVault();
  if (!state) throw Error('Vault Mint A не найден.');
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
    return {...row, operation:decoded?.name, amount:decoded?.data.amount ?? decoded?.data.shares ?? decoded?.data.amountIn, toSecond:decoded?.data.toSecond};
  });
}
