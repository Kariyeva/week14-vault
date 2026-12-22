import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {vaultAddress} from './client.js';
import {clmmVault} from './clmm/transactions.js';
import {swapVault} from './swap/swap.js';
import config from './config.json' with {type:'json'};
import pool from '../../config/raydium-pool.json' with {type:'json'};
import idl from './idl.json' with {type:'json'};

test('Dashboard, Swap and CLMM share one Mint A strategy PDA', () => {
  const derive = mint => PublicKey.findProgramAddressSync(
    [Buffer.from('vault'), new PublicKey(mint).toBuffer()], new PublicKey(config.program)
  )[0];
  assert.equal(config.mint, pool.mintA);
  assert.ok(swapVault.equals(clmmVault));
  assert.ok(swapVault.equals(derive(pool.mintA)));
  assert.ok(vaultAddress.equals(swapVault) && !vaultAddress.equals(derive(pool.mintB)));
});

test('the merged IDL exposes all web instructions and unique account layouts', () => {
  assert.equal(idl.address, config.program);
  for (const entries of [idl.instructions, idl.accounts, idl.types]) {
    assert.equal(new Set(entries.map(item => item.name)).size, entries.length);
  }
  for (const name of ['initialize_vault','create_user_card','deposit','withdraw',
    'swap_tokens','collect_fees','open_position','close_position']) {
    assert.ok(idl.instructions.some(ix => ix.name === name), name);
  }
  for (const name of ['VaultState','UserCard','SwapStrategy']) {
    assert.ok(idl.accounts.some(account => account.name === name), name);
    assert.ok(idl.types.some(type => type.name === name), name);
  }
});
