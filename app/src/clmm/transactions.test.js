import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Program} from '@coral-xyz/anchor';
import {Keypair, PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import idl from '../idl.json' with {type:'json'};
import {ARRAYS, selectRange, suggestedRange} from './position.js';
import {
  buildTransaction, clmmVault, closeMinima, readPosition, requirePositionAdmin,
  runOperation, signPlan
} from './transactions.js';

const admin = Keypair.generate();
const nft = Keypair.generate();
const vault = {admin:admin.publicKey, positionNftMint:Keypair.generate().publicKey};
const state = {
  program:new Program(idl,{connection:{}}), vault,
  position:{tickLower:-120,tickUpper:0}, pool:{tickCurrent:-73}
};
const empty = {...state,position:null,vault:{...vault,positionNftMint:PublicKey.default}};
const params = {tickLower:-180,tickUpper:0,amountA:3000000n,amountB:5000000n};
const hash = PublicKey.default.toBase58();
const build = (kind,source=state,limits=params) =>
  buildTransaction(source,kind,limits,hash,nft.publicKey,[250000n,400000n]);
const nameOf = ix => Buffer.from(ix.data).subarray(0,8).toString('hex');
const discriminator = name => createHash('sha256').update('global:'+name).digest('hex').slice(0,16);

test('week 13 Vault and prepared tick arrays match the on-chain accounts',async () => {
  assert.equal(clmmVault.toBase58(),'4AWPqCSaV8h4J1pVL9AtSCrL86c1VVGFfYXUrAYAuZg9');
  const {message} = await build('open', empty);
  const ix = message.compiledInstructions[1];
  const keys = ix.accountKeyIndexes.map(i => message.staticAccountKeys[i]);
  assert.equal(nameOf(ix),discriminator('open_position'));
  assert.equal(message.header.numRequiredSignatures,2);
  assert.ok(keys[1].equals(clmmVault));
  assert.ok(keys[6].equals(nft.publicKey));
  assert.ok(keys[7].equals(getAssociatedTokenAddressSync(nft.publicKey,clmmVault,true,TOKEN_2022_PROGRAM_ID)));
  assert.equal(keys[9].toBase58(),ARRAYS.lowerAddress);
  assert.equal(keys[10].toBase58(),ARRAYS.upperAddress);
  const bytes = Buffer.from(ix.data);
  assert.equal(bytes.readInt32LE(8),-180);
  assert.equal(bytes.readBigUInt64LE(24),params.amountA);
  assert.equal(bytes.readBigUInt64LE(32),params.amountB);
  assert.equal(bytes[40],1);
});

test('rebalance closes before opening, fits one packet and preserves the NFT signature',async () => {
  const tx = await build('rebalance');
  assert.deepEqual(tx.message.compiledInstructions.slice(1).map(nameOf),
    ['close_position','open_position'].map(discriminator));
  assert.ok(tx.serialize().length <= 1232);
  tx.sign([nft]);
  const partial = tx.signatures[1].slice();
  const wallet = {isPhantom:true, publicKey:admin.publicKey,
    async signTransaction(transaction) {transaction.sign([admin]); return transaction;}};
  const signed = await signPlan(() => wallet,admin.publicKey,tx);
  assert.deepEqual(signed.signatures[1],partial);
});

test('collect and close use the existing NFT and encode withdrawal minima',async () => {
  for (const kind of ['collect','close']) {
    const {message} = await build(kind);
    const ix = message.compiledInstructions[1];
    assert.equal(message.header.numRequiredSignatures,1);
    assert.ok(message.staticAccountKeys[ix.accountKeyIndexes[6]].equals(vault.positionNftMint));
    assert.equal(nameOf(ix),discriminator(kind === 'collect' ? 'collect_fees' : 'close_position'));
    if (kind === 'close') {
      assert.equal(Buffer.from(ix.data).readBigUInt64LE(8),250000n);
      assert.equal(Buffer.from(ix.data).readBigUInt64LE(16),400000n);
    }
  }
});

test('1% protection uses only returned principal and accounts for previous fee collections', () => {
  const before = {balances:[2n,1n], vault:{feesCollectedA:4n, feesCollectedB:1n}};
  const after = {balances:[110n,1n], vault:{feesCollectedA:12n, feesCollectedB:1n}};
  assert.deepEqual(closeMinima(before,after),[99n,0n]);
  assert.throws(() => closeMinima(before,before),/ликвидности/);
});

test('range follows the current tick and remains within the supported arrays', () => {
  const result = selectRange(...suggestedRange(-73));
  assert.deepEqual([result.tickLower,result.tickUpper],[-180,0]);
  assert.equal(selectRange('0.99','1.00005').tickUpper,60);
  assert.throws(() => suggestedRange(3600),/массивов/);
});

test('wrong network, missing role, disconnected wallet and changed signer stop execution',async () => {
  await assert.rejects(readPosition({getGenesisHash:async () => 'other'}),/Devnet/);
  assert.throws(() => requirePositionAdmin(null,vault.admin),/Phantom/);
  const other = {isPhantom:true, publicKey:nft.publicKey};
  await assert.rejects(runOperation({getWallet:() => other},state,'collect'),/администратора/);
  let wallet = {isPhantom:true, publicKey:vault.admin, async signTransaction(tx) {wallet=other; return tx;}};
  await assert.rejects(signPlan(() => wallet,vault.admin,await build('collect')),/администратора/);
  wallet = {isPhantom:true, publicKey:vault.admin, async signTransaction() {throw {code:4001};}};
  await assert.rejects(signPlan(() => wallet,vault.admin,await build('close')),{code:4001});
});

test('rejects invalid state, paused openings, identical and out-of-price ranges',async () => {
  await assert.rejects(build('open'),/открыта/);
  await assert.rejects(build('collect',empty),/Нет открытой/);
  await assert.rejects(build('open',{...empty,vault:{...empty.vault,paused:true}}),/паузе/);
  await assert.rejects(build('rebalance',state,{...params,tickLower:-120}),/измените/);
  await assert.rejects(build('rebalance',state,{...params,tickLower:-60}),/диапазон/);
});
