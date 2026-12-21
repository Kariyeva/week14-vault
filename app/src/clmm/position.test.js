import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARRAYS, decodePool, decodePosition, formatPrice, formatUnits, parsePrice, parseTokenAmount,
  positionCommand, priceToTick, rangeStatus, selectRange, sqrtPriceToPrice, tickArrayStart, tickToPrice
} from './position.js';

test('converts between ticks and prices', () => {
  assert.equal(priceToTick(1), 0);
  assert.equal(priceToTick(tickToPrice(60)), 60);
  assert.equal(priceToTick(tickToPrice(-1080)), -1080);
  assert.equal(formatPrice(tickToPrice(0)), '1');
  assert.equal(formatPrice(tickToPrice(960)), '1.100754');
});

test('finds tick array start for the pool spacing', () => {
  assert.equal(tickArrayStart(-1080, 60), -3600);
  assert.equal(tickArrayStart(-1, 60), -3600);
  assert.equal(tickArrayStart(0, 60), 0);
  assert.equal(tickArrayStart(3599, 60), 0);
  assert.equal(tickArrayStart(3600, 60), 3600);
  assert.deepEqual([ARRAYS.lower, ARRAYS.upper], [-3600, 0]);
});

test('selects a range aligned to tick spacing', () => {
  const range = selectRange('0.99', '1.01');
  assert.equal(Math.abs(range.tickLower % 60), 0);
  assert.equal(range.tickUpper % 60, 0);
  assert.ok(range.priceLower <= 0.99 && range.priceUpper >= 1.01);
  assert.deepEqual([range.tickLower, range.tickUpper], [-120, 120]);
  assert.deepEqual(
    [selectRange('0.897632', '1.100754').tickLower, selectRange('0.897632', '1.100754').tickUpper],
    [-1080, 960]);
});

test('rejects invalid ranges', () => {
  assert.throws(() => selectRange('1.1', '0.9'), /меньше верхней/);
  assert.throws(() => selectRange('abc', '1'), /положительным числом/);
  assert.throws(() => selectRange('0', '1'), /больше нуля/);
  assert.throws(() => selectRange('0.5', '1.1'), /массивов тиков/);
  assert.throws(() => selectRange('0.9', '2'), /массивов тиков/);
  assert.throws(() => selectRange('1.001', '1.002'), /массивов тиков/);
});

test('reports whether the price is inside the position', () => {
  assert.equal(rangeStatus(0, -60, 60), 'inside');
  assert.equal(rangeStatus(-60, -60, 60), 'inside');
  assert.equal(rangeStatus(60, -60, 60), 'above');
  assert.equal(rangeStatus(-61, -60, 60), 'below');
  assert.equal(rangeStatus(null, -60, 60), 'unknown');
});

test('parses token limits and formats fees', () => {
  assert.equal(parseTokenAmount('3'), 3000000n);
  assert.equal(parseTokenAmount('0,5'), 500000n);
  assert.equal(parseTokenAmount(''), 0n);
  assert.throws(() => parseTokenAmount('1.0000001'));
  assert.throws(() => parseTokenAmount('-1'));
  assert.equal(formatUnits(1234500n), '1.2345');
  assert.equal(formatUnits('0'), '0');
  assert.equal(formatUnits(null), '—');
  assert.equal(parsePrice(' 1,05 '), 1.05);
});

test('decodes Raydium pool and position accounts', () => {
  const pool = new Uint8Array(1544);
  const poolView = new DataView(pool.buffer);
  pool[233] = 6; pool[234] = 6;
  poolView.setUint16(235, 60, true);
  poolView.setBigUint64(237, 21338374629n, true);
  poolView.setBigUint64(261, 1n, true); // sqrt price = 2^64 → цена 1
  poolView.setInt32(269, -150, true);
  const decodedPool = decodePool(pool);
  assert.equal(decodedPool.spacing, 60);
  assert.equal(decodedPool.liquidity, 21338374629n);
  assert.equal(decodedPool.tickCurrent, -150);
  assert.equal(sqrtPriceToPrice(decodedPool.sqrtPriceX64, 6, 6), 1);

  const position = new Uint8Array(281);
  const positionView = new DataView(position.buffer);
  position.fill(7, 9, 41);
  positionView.setInt32(73, -120, true);
  positionView.setInt32(77, 0, true);
  positionView.setBigUint64(81, 863302400n, true);
  positionView.setBigUint64(129, 25000n, true);
  positionView.setBigUint64(137, 1n, true);
  const decoded = decodePosition(position);
  assert.deepEqual([decoded.tickLower, decoded.tickUpper], [-120, 0]);
  assert.equal(decoded.liquidity, 863302400n);
  assert.deepEqual([decoded.feesOwedA, decoded.feesOwedB], [25000n, 1n]);
  assert.equal(decoded.nftMint[0], 7);
  assert.throws(() => decodePool(new Uint8Array(10)));
  assert.throws(() => decodePosition(new Uint8Array(10)));
});

test('builds admin commands for position operations', () => {
  const open = positionCommand('open', {tickLower:-120, tickUpper:60, amountA:3000000n, amountB:0n});
  assert.match(open, /TICK_LOWER=-120 TICK_UPPER=60 AMOUNT_A_MAX=3000000 AMOUNT_B_MAX=0/);
  assert.match(open, /09-open-position\.cjs$/);
  assert.match(positionCommand('collect'), /13-collect-fees\.cjs$/);
  assert.match(positionCommand('close'), /SLIPPAGE_BPS=100 .*15-close-old-position\.cjs$/);
  assert.throws(() => positionCommand('open', {tickLower:-60, tickUpper:60}), /лимит/);
  assert.throws(() => positionCommand('swap'));
});
