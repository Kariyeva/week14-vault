import {Program} from '@coral-xyz/anchor';
import BN from 'bn.js';
import {Buffer} from 'buffer';
import {
  ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY,
  TransactionMessage, VersionedTransaction
} from '@solana/web3.js';
import {
  AccountLayout, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount
} from '@solana/spl-token';
import config from '../config.json' with {type:'json'};
import idl from '../idl.json' with {type:'json'};
import poolConfig from '../../../config/raydium-pool.json' with {type:'json'};
import {ARRAYS, POOL, decodePool, decodePosition, rangeStatus, tickArrayStart} from './position.js';

const key = value => new PublicKey(value);
const programId = key(config.program);
const clmmProgram = key(POOL.program);
const poolState = key(POOL.id);
const mintA = key(poolConfig.mintA);
const mintB = key(poolConfig.mintB);
const tokenVault0 = key(poolConfig.accounts.mintAVault);
const tokenVault1 = key(poolConfig.accounts.mintBVault);
const pda = (owner, seed, address) =>
  PublicKey.findProgramAddressSync([Buffer.from(seed), address.toBuffer()], owner)[0];

// The week 14 deposit demo uses mint B. Only this panel uses the strategy for mint A.
export const clmmVault = pda(programId, 'vault', mintA);
const swapStrategy = pda(programId, 'strategy', clmmVault);
const accountA = pda(programId, 'vault_tokens', mintA);
const accountB = pda(programId, 'vault_second', clmmVault);
const personal = mint => pda(clmmProgram, 'position', mint);
const bn = value => new BN(value.toString());
const amount = value => BigInt(value.toString());
const mintAt = (bytes, start) => key(bytes.subarray(start, start + 32));

function owned(info, owner, name) {
  if (!info?.owner.equals(owner)) throw Error('Проверьте аккаунт Devnet — ' + name);
  return info.data;
}

export async function readPosition(connection, minContextSlot) {
  if (idl.address !== config.program || poolConfig.network !== 'devnet' ||
      await connection.getGenesisHash() !== config.genesis) throw Error('Требуется программа Solana Devnet.');
  const program = new Program(idl, {connection});
  const {context, value} = await connection.getMultipleAccountsInfoAndContext(
    [clmmVault, swapStrategy, poolState, accountA, accountB], {commitment:'confirmed', minContextSlot});
  const decode = (i, name) => program.coder.accounts.decode(name, owned(value[i], programId, name));
  const vault = decode(0, 'vaultState');
  const strategy = decode(1, 'swapStrategy');
  const bytes = owned(value[2], clmmProgram, 'пул');
  const pool = decodePool(bytes);
  if (!vault.tokenMint.equals(mintA) || !vault.vaultTokenAccount.equals(accountA) ||
      !strategy.vault.equals(clmmVault) || !strategy.pool.equals(poolState) ||
      !strategy.secondMint.equals(mintB) || !strategy.secondAccount.equals(accountB) ||
      !mintAt(bytes,73).equals(mintA) || !mintAt(bytes,105).equals(mintB) ||
      !mintAt(bytes,137).equals(tokenVault0) || !mintAt(bytes,169).equals(tokenVault1) ||
      pool.spacing !== POOL.spacing || pool.decimalsA !== POOL.decimalsA || pool.decimalsB !== POOL.decimalsB) {
    throw Error('Vault, стратегия и пул Raydium не совпадают.');
  }
  const balances = [accountA, accountB].map((address,i) => {
    const token = unpackAccount(address, value[3+i]);
    if (!token.owner.equals(clmmVault) || !token.mint.equals(i ? mintB : mintA))
      throw Error('Неверный владелец или mint счёта Vault.');
    return token.amount;
  });
  let position = null;
  const mint = vault.positionNftMint;
  if (!mint.equals(PublicKey.default)) {
    const raw = await connection.getAccountInfo(personal(mint), {commitment:'confirmed', minContextSlot:context.slot});
    position = decodePosition(owned(raw, clmmProgram, 'позиция'));
    if (!key(position.poolId).equals(poolState) || !key(position.nftMint).equals(mint))
      throw Error('Позиция не принадлежит пулу или NFT Vault.');
  }
  return {vault, pool, position, nft:position ? mint.toBase58() : null, balances, slot:context.slot, program};
}

export function checkRange(params, pool) {
  const {tickLower, tickUpper, amountA, amountB} = params;
  if (![tickLower,tickUpper].every(t => Number.isInteger(t) && t % POOL.spacing === 0) ||
      tickArrayStart(tickLower) !== ARRAYS.lower || tickArrayStart(tickUpper) !== ARRAYS.upper ||
      tickLower >= tickUpper || rangeStatus(pool.tickCurrent,tickLower,tickUpper) !== 'inside')
    throw Error('Выберите диапазон вокруг текущего тика в подготовленных массивах.');
  if (amountA <= 0n || amountB < 0n) throw Error('Укажите положительный лимит Mint A и лимит Mint B.');
}

function tickArray(tick) {
  const start = Buffer.alloc(4);
  start.writeInt32BE(tickArrayStart(tick));
  return PublicKey.findProgramAddressSync([Buffer.from('tick_array'), poolState.toBuffer(), start], clmmProgram)[0];
}

function accounts(admin, positionNftMint, ticks) {
  return {
    admin, vaultState:clmmVault, swapStrategy, vaultTokenAccount:accountA, vaultTokenAccountB:accountB,
    poolState, positionNftMint, personalPosition:personal(positionNftMint),
    positionNftAccount:getAssociatedTokenAddressSync(positionNftMint, clmmVault, true, TOKEN_2022_PROGRAM_ID),
    tickArrayLower:tickArray(ticks.tickLower), tickArrayUpper:tickArray(ticks.tickUpper),
    tokenVault0, tokenVault1, vault0Mint:mintA, vault1Mint:mintB, clmmProgram,
    tokenProgram:TOKEN_PROGRAM_ID, tokenProgram2022:TOKEN_2022_PROGRAM_ID,
    systemProgram:SystemProgram.programId
  };
}

export async function buildTransaction(state, kind, params, blockhash, newMint, minima) {
  const {vault, position, program} = state;
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({units:kind === 'rebalance' ? 1200000 : 600000})];
  if (!['collect','open','close','rebalance'].includes(kind)) throw Error('Неизвестная операция CLMM.');
  if (kind !== 'open') {
    if (!position) throw Error('Нет открытой позиции.');
    const method = kind === 'collect' ? program.methods.collectFees() :
      program.methods.closePosition(bn(minima[0]), bn(minima[1]));
    instructions.push(await method.accountsStrict({
      ...accounts(vault.admin, vault.positionNftMint, position),
      memoProgram:key('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
    }).instruction());
  }
  if (kind === 'open' || kind === 'rebalance') {
    if (vault.paused || (kind === 'open' && position)) throw Error('Vault на паузе или позиция уже открыта.');
    checkRange(params, state.pool);
    const {tickLower, tickUpper, amountA, amountB} = params;
    if (position && tickLower === position.tickLower && tickUpper === position.tickUpper)
      throw Error('Для ребалансировки измените диапазон.');
    instructions.push(await program.methods.openPosition(tickLower, tickUpper, ARRAYS.lower, ARRAYS.upper,
      bn(amountA), bn(amountB), true).accountsStrict({
      ...accounts(vault.admin, newMint, params), rent:SYSVAR_RENT_PUBKEY,
      associatedTokenProgram:ASSOCIATED_TOKEN_PROGRAM_ID
    }).instruction());
  }
  return new VersionedTransaction(new TransactionMessage({
    payerKey:vault.admin, recentBlockhash:blockhash, instructions
  }).compileToV0Message());
}

async function simulate(connection, state, tx) {
  const {value} = await connection.simulateTransaction(tx, {
    sigVerify:false, commitment:'confirmed', minContextSlot:state.slot,
    accounts:{encoding:'base64', addresses:[accountA, accountB, clmmVault].map(a => a.toBase58())}
  });
  if (value.err) {
    const reason = value.logs?.find(line => line.includes('Error Message:'));
    throw Error('Симуляция отклонена. ' + (reason || JSON.stringify(value.err)));
  }
  if (value.accounts?.length !== 3 || value.accounts.some(a => !a))
    throw Error('RPC не вернул результат симуляции Vault.');
  const data = value.accounts.map(a => Buffer.from(a.data[0], 'base64'));
  const balances = data.slice(0,2).map(bytes => AccountLayout.decode(bytes).amount);
  const vault = state.program.coder.accounts.decode('vaultState', data[2]);
  return {balances, vault, units:value.unitsConsumed};
}

// close_position collects fees separately before applying minima to principal.
export function closeMinima(before, after) {
  const gains = after.balances.map((balance,i) => {
    const field = i ? 'feesCollectedB' : 'feesCollectedA';
    const fees = amount(after.vault[field]) - amount(before.vault[field]);
    return balance - before.balances[i] - fees;
  });
  if (gains.some(v => v < 0n) || !gains.some(v => v > 0n))
    throw Error('Не удалось подтвердить возврат ликвидности.');
  return gains.map(v => v === 0n ? 0n : (v * 99n / 100n || 1n));
}

export async function prepare(connection, state, kind, params) {
  const opening = kind === 'open' || kind === 'rebalance';
  const nft = opening ? Keypair.generate() : null;
  const latest = await connection.getLatestBlockhash('confirmed');
  let minima;
  let available = state.balances;
  if (kind === 'close' || kind === 'rebalance') {
    const probe = await buildTransaction(state,'close',null,latest.blockhash,null,[0n,0n]);
    const closed = await simulate(connection, state, probe);
    minima = closeMinima(state, closed);
    available = closed.balances;
  }
  if (opening && (params.amountA > available[0] || params.amountB > available[1]))
    throw Error('Лимиты превышают доступные токены Vault.');
  const tx = await buildTransaction(state,kind,params,latest.blockhash,nft?.publicKey,minima);
  const result = await simulate(connection, state, tx);
  const expected = opening ? nft.publicKey : kind === 'close' ? PublicKey.default : state.vault.positionNftMint;
  if (!result.vault.positionNftMint.equals(expected)) throw Error('Симуляция вернула неожиданный NFT позиции.');
  if (nft) tx.sign([nft]);
  return {tx, latest, minima, result, expected};
}

export function requirePositionAdmin(wallet, admin) {
  if (!wallet?.isPhantom || !wallet.publicKey?.equals(admin))
    throw Error('Подключите Phantom администратора CLMM Vault.');
}

export async function signPlan(getWallet, admin, tx) {
  const wallet = getWallet();
  requirePositionAdmin(wallet, admin);
  const original = Buffer.from(tx.message.serialize());
  const signed = await wallet.signTransaction(tx);
  requirePositionAdmin(getWallet(), admin);
  if (!original.equals(Buffer.from(signed.message.serialize())) ||
      signed.signatures.some(sig => !sig.some(Boolean))) throw Error('Проверьте сообщение и подписи транзакции.');
  return signed;
}

export async function runOperation(ctx, shown, kind, params, approve, onSent) {
  const {connection} = ctx;
  const check = () => requirePositionAdmin(ctx.getWallet(), shown.vault.admin);
  check();
  const current = await readPosition(connection);
  if (!current.vault.admin.equals(shown.vault.admin) || current.nft !== shown.nft)
    throw Error('Администратор или позиция изменились. Проверьте обновлённые данные.');
  const plan = await prepare(connection,current,kind,params);
  check();
  const {tx, latest, expected, result} = plan;
  const gains = result.balances.map((v,i) => v - current.balances[i]);
  if (kind === 'collect' && gains.every(v => v === 0n))
    throw Error('По симуляции комиссий к сбору пока нет. Подпись не требуется.');
  if (!approve(plan, gains)) throw Error('Операция отменена до подписи.');
  const signed = await signPlan(ctx.getWallet, shown.vault.admin, tx);
  const signature = await connection.sendRawTransaction(signed.serialize(), {
    skipPreflight:false, preflightCommitment:'confirmed', minContextSlot:current.slot
  });
  onSent(signature);
  for (let i = 0; i < 45; i++) {
    const {value} = await connection.getSignatureStatus(signature, {searchTransactionHistory:true});
    if (value?.err) throw Error('Отклонено в Devnet. ' + JSON.stringify(value.err));
    if (['confirmed','finalized'].includes(value?.confirmationStatus)) return {expected, slot:value.slot};
    if (!value && i % 5 === 0 && await connection.getBlockHeight('confirmed') > latest.lastValidBlockHeight) break;
    await new Promise(resolve => setTimeout(resolve,2000));
  }
  throw Error('Нет подтверждения. Перед повтором проверьте Explorer.');
}
