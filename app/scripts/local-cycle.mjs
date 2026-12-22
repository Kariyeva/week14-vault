// Disposable validator only. No existing wallet, ledger or Devnet transaction.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {once} from 'node:events';
import BN from 'bn.js';
import {Program} from '@coral-xyz/anchor';
import {Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Transaction,
  TransactionInstruction, sendAndConfirmTransaction} from '@solana/web3.js';
import {AccountLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAccount,
  getAccount, createAssociatedTokenAccount} from '@solana/spl-token';
import cfg from '../src/config.json' with {type:'json'};
import idl from '../src/idl.json' with {type:'json'};
import pool from '../../config/raydium-pool.json' with {type:'json'};
import ticks from '../../config/raydium-position.json' with {type:'json'};
import {vaultAddress, accountA, accountB, mint, mintB, shareMint, strategyAddress, cardAddress} from '../src/addresses.js';
import {quotePool, readSwapState, simulateSwap, formatUnits, requireSwapAdmin} from '../src/swap/swap.js';
import {readPosition, prepare, requirePositionAdmin} from '../src/clmm/transactions.js';

globalThis.__LOCAL_RPC__ = true;
globalThis.location = {origin:'http://127.0.0.1:18999'};
const {connection:c, getUser, getVault, runAction, requireAdmin} = await import('../src/client.js');
assert.equal(c.rpcEndpoint,'http://127.0.0.1:18999/rpc');
const payer = Keypair.generate(), depositor = Keypair.generate();
const admin = payer.publicKey, user = depositor.publicKey;
const dir = mkdtempSync(join(tmpdir(),'vault-cycle-'));
const args = ['--bind-address','127.0.0.1','--rpc-port','18999','--quiet','--mint',String(admin),
  '--url','https://api.devnet.solana.com','--clone-upgradeable-program',cfg.program,
  '--clone-upgradeable-program',pool.programId];
for (const address of [pool.poolId,pool.configId,pool.mintA,pool.mintB,pool.accounts.mintAVault,
  pool.accounts.mintBVault,pool.accounts.observationId,pool.accounts.exBitmapAccount,
  ticks.tickArrayLower,ticks.tickArrayUpper]) args.push('--clone',address);
function fund(owner) {
  const ata = getAssociatedTokenAddressSync(mint,owner);
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({mint,owner,amount:100000000n,delegateOption:0,delegate:PublicKey.default,
    state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,
    closeAuthority:PublicKey.default},data);
  const file = join(dir,ata+'.json');
  writeFileSync(file,JSON.stringify({pubkey:String(ata),account:{lamports:2039280,
    data:[data.toString('base64'),'base64'],owner:String(TOKEN_PROGRAM_ID),executable:false,rentEpoch:0}}));
  args.push('--account',String(ata),file);
  return ata;
}
fund(user);
const traderA = fund(admin);
const validator = spawn('solana-test-validator',args,{cwd:dir,stdio:'inherit'});
const exit = once(validator,'exit');
try {
  for (let n=0;n<90;n++) {
    if (validator.exitCode != null) throw Error('Validator failed');
    if (await c.getGenesisHash().catch(()=>null)) break;
    await wait(1000);
  }
  const hash = await c.getGenesisHash();
  assert.notEqual(hash,cfg.genesis);
  assert.ok(await c.getBalance(admin)>0);
  // In-memory JSON module cache of this process only.
  cfg.genesis = hash;
  for (let n=0;await c.getSlot() < 8;n++) {
    assert.ok(n < 60,'Validator did not advance');
    await wait(500);
  }
  await cycle();
} finally {
  if (validator.pid && validator.exitCode == null) validator.kill('SIGTERM');
  await exit;
  rmSync(dir,{recursive:true,force:true});
}

function discriminator(name) {
  return createHash('sha256').update('global:'+name).digest().subarray(0,8);
}
async function send(...ix) {
  return sendAndConfirmTransaction(c,new Transaction().add(...ix),[payer],{commitment:'confirmed'});
}
async function cycle() {
  const setup = structuredClone(idl);
  setup.instructions.push({name:'initialize_swap',discriminator:[...discriminator('initialize_swap')],
    accounts:['vault_state','swap_strategy','pool_state','second_mint','second_token_account','admin',
      'token_program','system_program'].map((name,i)=>({name,writable:[1,4,5].includes(i),signer:i===5})),args:[]});
  const program = new Program(setup,{connection:c});
  const feeWallet = await createAccount(c,payer,mint,Keypair.generate().publicKey);
  const common = {vaultState:vaultAddress,admin,tokenProgram:TOKEN_PROGRAM_ID,systemProgram:SystemProgram.programId};
  await send(SystemProgram.transfer({fromPubkey:admin,toPubkey:user,lamports:1e9}),
    await program.methods.initializeVault().accountsStrict({...common,vaultTokenAccount:accountA,
      shareMint,tokenMint:mint,feeWallet,rent:SYSVAR_RENT_PUBKEY}).instruction());
  await send(await program.methods.initializeSwap().accountsStrict({...common,swapStrategy:strategyAddress,
    poolState:new PublicKey(pool.poolId),secondMint:mintB,secondTokenAccount:accountB}).instruction());
  const wallet = {isPhantom:true,publicKey:user,signTransaction:async tx=>{tx.sign(depositor); return tx;}};
  const action = (kind,amount)=>runAction(wallet,user,kind,amount,()=>{});
  await assert.rejects(requireAdmin(wallet),/администратора/);
  assert.throws(()=>requireSwapAdmin(wallet,{admin}),/администратора/);
  assert.throws(()=>requirePositionAdmin(wallet,admin),/администратора/);
  await action('card');
  await action('deposit',100000000n);
  const initial = await getVault();
  const view = await getUser(user,initial);
  assert.equal((await getAccount(c,feeWallet)).amount,1000000n);
  for (const n of [initial.balanceA,initial.totalTokens,initial.totalShares,view.card.shares,view.shares])
    assert.equal(n,99000000n);
  assert.equal(view.balance,0n);
  console.log('Deposit',initial.balanceA,view.shares);
  async function submit(tx,block) {
    tx.sign([payer]);
    const signature = await c.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'});
    assert.equal((await c.confirmTransaction({...block,signature},'confirmed')).value.err,null);
  }
  async function swap(direction,amount) {
    const q = await quotePool(c,formatUnits(amount,6),'1',direction);
    const state = await readSwapState(c,vaultAddress,q.data);
    requireSwapAdmin({publicKey:admin,isPhantom:true},state.vault);
    const {transaction,block} = await simulateSwap(c,vaultAddress,q,q.data,state);
    await submit(transaction,block);
    const v = await getVault();
    assert.equal(v.balanceA,v.totalTokens);
    assert.equal(v.totalShares,initial.totalShares);
    const [i,o] = direction === 'a-to-b' ? [0,1] : [1,0];
    const balances = [v.balanceA,v.balanceB];
    assert.equal(state.balances[i]-balances[i],amount);
    assert.ok(balances[o]-state.balances[o]>=q.minimumOut);
    console.log(direction,...balances);
    return v;
  }
  async function position(kind) {
    const state = await readPosition(c);
    const {tx,latest,result} = await prepare(c,state,kind,
      {tickLower:-1080,tickUpper:960,amountA:3000000n,amountB:5000000n});
    await submit(tx,latest);
    const v = await getVault();
    assert.deepEqual([v.balanceA,v.balanceB],result.balances);
    assert.equal(v.swapActive,true);
    assert.equal(v.totalShares,initial.totalShares);
    console.log(kind,v.balanceA,v.balanceB);
    return v;
  }
  async function locked() {
    const accounts = {vaultState:vaultAddress,userCard:cardAddress(user),user,shareMint,
      vaultTokenAccount:accountA,userTokenAccount:view.base,userShareAccount:view.share,tokenProgram:TOKEN_PROGRAM_ID};
    for (const kind of ['deposit','withdraw']) {
      await assert.rejects(action(kind,1000000n),/рыночную/);
      const ix = await program.methods[kind](new BN(1000000)).accountsStrict(
        kind === 'deposit' ? {...accounts,feeWallet} : accounts).instruction();
      const {value} = await c.simulateTransaction(new Transaction().add(ix),[depositor]);
      assert.ok(value.err);
      assert.match(value.logs.join('\n'),/StrategyActive/);
    }
  }
  const swapped = await swap('a-to-b',10000000n);
  await locked();
  const opened = await position('open');
  assert.ok(opened.balanceA < swapped.balanceA && opened.balanceB < swapped.balanceB);
  await locked();
  await trade();
  const collected = await position('collect');
  assert.ok(collected.balanceA > opened.balanceA);
  for (const key of ['A','B']) {
    const fee = 'feesCollected'+key;
    assert.equal(collected['balance'+key]-opened['balance'+key],
      BigInt(collected[fee].toString())-BigInt(opened[fee].toString()));
  }
  const closed = await position('close');
  assert.ok(closed.positionNftMint.equals(PublicKey.default));
  assert.equal(closed.balanceA,closed.totalTokens);
  assert.ok(closed.balanceA > collected.balanceA && closed.balanceB > collected.balanceB);
  await locked();
  const returned = await swap('b-to-a',closed.balanceB);
  assert.equal(returned.balanceB,0n);
  assert.equal(returned.swapActive,false);
  await action('withdraw',view.shares);
  const final = await getVault();
  const redeemed = await getUser(user,final);
  assert.equal(redeemed.balance,returned.totalTokens);
  for (const n of [final.totalShares,final.totalTokens,final.balanceA,final.balanceB,
    redeemed.shares,redeemed.card.shares]) assert.equal(n,0n);
  assert.equal((await getAccount(c,feeWallet)).amount,1000000n);
  console.log('Withdraw',redeemed.balance,'shares left',redeemed.shares);
}

// Independent trade outside the Vault to generate actual CLMM fees.
async function trade() {
  const traderB = await createAssociatedTokenAccount(c,payer,mintB,admin);
  const data = Buffer.alloc(41);
  discriminator('swap').copy(data);
  data.writeBigUInt64LE(5000000n,8);
  data.writeBigUInt64LE(4900000n,16);
  data[40] = 1;
  const keys = [admin,pool.configId,pool.poolId,traderA,traderB,pool.accounts.mintAVault,
    pool.accounts.mintBVault,pool.accounts.observationId,TOKEN_PROGRAM_ID,
    ticks.tickArrayLower,ticks.tickArrayUpper].map((address,i)=>({
      pubkey:new PublicKey(address),isSigner:i===0,isWritable:![0,1,8].includes(i)
    }));
  await send(new TransactionInstruction({programId:new PublicKey(pool.programId),keys,data}));
}
