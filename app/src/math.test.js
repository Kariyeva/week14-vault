import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, format, checkedQuote } from './math.js';
const vault = {minDeposit:1_000_000n, decimals:6, totalTokens:0n, totalShares:0n};
const user = {balance:150_000_000n, shares:0n, card:{shares:0n}};
test('decimal input is exact and refuses invalid values', () => {
  assert.equal(format(parseAmount('100,5')), '100.5');
  assert.equal(format(0n), '0');
  for(const value of ['0', '-1', '1e2', '0.0000001', '18446744073709.551616']) assert.throws(() => parseAmount(value));
});
test('demo deposit after fee and partial withdrawal', () => {
  const deposit = checkedQuote('deposit', parseAmount('10'), vault, user);
  assert.deepEqual(deposit, {fee:100000n, shares:9_900_000n});
  assert.deepEqual(checkedQuote('withdraw', parseAmount('4'), {...vault,totalTokens:9_900_000n,totalShares:9_900_000n}, {...user,shares:9_900_000n,card:{shares:9_900_000n}}), {tokens:4_000_000n});
});
test('minimum, card, overdraft, and strategy restrictions', () => {
  assert.throws(() => checkedQuote('deposit', 999999n, vault, user), /Минимальный/);
  assert.throws(() => checkedQuote('deposit', 151_000_000n, vault, user), /Недостаточно токенов/);
  assert.throws(() => checkedQuote('deposit', 1_000_000n, {...vault,swapActive:true}, user), /рыночную/);
  assert.throws(() => checkedQuote('deposit', 1_000_000n, {...vault,paused:true}, user), /паузе/);
  assert.throws(() => checkedQuote('withdraw', 1n, vault, {...user,card:null}), /карточку/);
  assert.throws(() => checkedQuote('withdraw', 1n, vault, user), /Недостаточно shares/);
});
test('withdrawal stays locked until the last B is swapped back, even after closing CLMM', () => {
  const state = {...vault,totalTokens:98954588n,totalShares:99000000n,paused:true};
  const owner = {...user,shares:state.totalShares,card:{shares:state.totalShares}};
  assert.throws(() => checkedQuote('withdraw',owner.shares,{...state,swapActive:true},owner),/рыночную/);
  assert.deepEqual(checkedQuote('withdraw',owner.shares,{...state,swapActive:false},owner),
    {tokens:state.totalTokens});
});
