import test from 'node:test';
import assert from 'node:assert/strict';
import {ownership, metrics, activityFields} from './dashboard.js';

test('ownership preserves precision and separates missing balances from zero', () => {
  assert.equal(ownership(1n,3n),'33.3333%');
  assert.equal(ownership(1n,2n**63n),'< 0.0001%');
  assert.equal(ownership(0n,10n),'0%');
  assert.equal(ownership(0n,0n),'—');
  assert.equal(metrics(null,null).balance,'—');
});

test('active strategy shows free balances without quoting stale totalTokens', () => {
  const result = metrics({totalShares:2000000n,totalTokens:3000000n,swapActive:true,balanceA:1200000n,balanceB:100000n},
    {shares:1000000n,sol:0,balance:0n});
  assert.equal(result.estimate,'—');
  assert.equal(result.price,'—');
  assert.equal(result.tokens,'1.2');
  assert.equal(result.freeB,'0.1');
  assert.equal(metrics({totalShares:2000000n,totalTokens:3000000n},{shares:1000000n,sol:0}).estimate,'1.5');
  assert.equal(result.fraction,'50%');
  assert.equal(result.strategy,'Активна');
});

test('history labels requested shares and leaves missing fields blank', () => {
  assert.deepEqual(activityFields({operation:'withdraw',amount:4000000n,err:{}}),
    ['Вывод','4 shares','Ошибка','—']);
  assert.equal(activityFields({}).at(1),'—');
});

test('strategy history identifies swaps and fee collection', () => {
  assert.equal(activityFields({operation:'swapTokens',toSecond:false})[0],'Swap B → A');
  assert.equal(activityFields({operation:'collectFees'})[0],'Сбор комиссий');
});
