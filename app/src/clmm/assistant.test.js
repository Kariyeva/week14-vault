import test from 'node:test';
import assert from 'node:assert/strict';
import {ARRAYS, POOL, selectRange} from './position.js';
import {proposeRange, rebalanceSignal} from './assistant.js';

test('signals inside, approaching, and outside the current position', () => {
  const position = {tickLower:-120,tickUpper:120};
  assert.equal(rebalanceSignal(0,position).state,'inside');
  assert.equal(rebalanceSignal(-100,position).state,'near-lower');
  assert.equal(rebalanceSignal(100,position).state,'near-upper');
  assert.deepEqual(rebalanceSignal(-121,position),{state:'outside',side:'lower'});
  assert.deepEqual(rebalanceSignal(120,position),{state:'outside',side:'upper'});
  assert.equal(rebalanceSignal(null,position).state,'unknown');
});

test('proposes an aligned range around the current tick inside prepared arrays', () => {
  const proposal = proposeRange(-73,{tickLower:-120,tickUpper:0});
  const parsed = selectRange(proposal.lowerText,proposal.upperText);
  assert.ok(proposal.tickLower <= -73 && proposal.tickUpper > -73);
  assert.equal(Math.abs(proposal.tickLower % POOL.spacing),0);
  assert.equal(Math.abs(proposal.tickUpper % POOL.spacing),0);
  assert.equal(Math.floor(proposal.tickLower / (POOL.spacing * 60)),Math.floor(ARRAYS.lower / (POOL.spacing * 60)));
  assert.equal(Math.floor(proposal.tickUpper / (POOL.spacing * 60)),Math.floor(ARRAYS.upper / (POOL.spacing * 60)));
  assert.deepEqual([parsed.tickLower,parsed.tickUpper],[proposal.tickLower,proposal.tickUpper]);
});

test('clamps suggestions to prepared tick arrays and rejects unsupported prices', () => {
  const proposal = proposeRange(3000,{tickLower:-120,tickUpper:0});
  assert.equal(proposal.tickLower,ARRAYS.lower + POOL.spacing * 59);
  assert.ok(proposal.tickUpper > 3000);
  assert.throws(() => proposeRange(3600,{tickLower:-120,tickUpper:0}),/подготовленных массивов/);
});