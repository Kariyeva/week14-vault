import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import anchor from '@coral-xyz/anchor';
const {Program, BN, web3} = anchor;
const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const cfg = json('./config.json');
const program = new Program(json('./idl.json'), {connection:{}});
const key = new web3.PublicKey(cfg.mint);
const state = {
  admin:key, tokenMint:key, vaultTokenAccount:key, shareMint:key, feeWallet:key,
  minDeposit:new BN(1000000), paused:false, swapActive:true,
  totalTokens:new BN(9900000), totalShares:new BN(9900000), bump:1,
  positionNftMint:key, feesCollectedA:new BN(816), feesCollectedB:new BN(0),
};
test('vault state matches contract binary layout', async () => {
  const encoded = await program.coder.accounts.encode('vaultState',state);
  assert.equal(encoded.length,243);
  const decoded = program.coder.accounts.decode('vaultState',encoded);
  assert.equal(decoded.swapActive,true);
  assert.equal(decoded.feesCollectedA.toString(),'816');
});
test('deposit passes writable fee wallet between source and share accounts', async () => {
  const feeWallet = web3.Keypair.generate().publicKey;
  const ix = await program.methods.deposit(new BN(10_000_000)).accountsStrict({
    vaultState:key,userCard:key,vaultTokenAccount:key,shareMint:key,userTokenAccount:key,
    feeWallet,userShareAccount:key,user:key,tokenProgram:web3.SystemProgram.programId,
  }).instruction();
  assert.equal(ix.programId.toBase58(),cfg.program);
  assert.equal(ix.keys.length,9);
  assert.equal(ix.keys[5].pubkey.toBase58(),feeWallet.toBase58());
  assert.equal(ix.keys[5].isWritable,true);
  assert.equal(ix.keys[7].isSigner,true);
  assert.deepEqual(ix.data.subarray(0,8),createHash('sha256').update('global:deposit').digest().subarray(0,8));
  assert.equal(ix.data.readBigUInt64LE(8),10_000_000n);
});
