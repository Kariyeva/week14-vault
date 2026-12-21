// Неделя 13 — позиция Raydium CLMM: состояние, ценовой диапазон, комиссии.
// Модуль подключается в слот `clmm` страницы администратора (admin.js):
//   import {mountPosition} from './clmm/position.js';
//   const modules = {swap:null, clmm:mountPosition};
import poolConfig from '../../../config/raydium-pool.json' with { type: 'json' };
import positionConfig from '../../../config/raydium-position.json' with { type: 'json' };

const TICK_BASE = 1.0001;
// В массиве тиков Raydium CLMM 60 инициализируемых тиков.
const TICKS_PER_ARRAY = 60;
const U64_MAX = 2n ** 64n - 1n;

export const POOL = {
  id: poolConfig.poolId,
  program: poolConfig.programId,
  spacing: poolConfig.tickSpacing,
  decimalsA: poolConfig.accounts.mintA.decimals,
  decimalsB: poolConfig.accounts.mintB.decimals
};

export function tickArrayStart(tick, spacing = POOL.spacing) {
  const size = spacing * TICKS_PER_ARRAY;
  return Math.floor(tick / size) * size;
}

// Скрипты открывают позицию на уже созданных массивах тиков из config/raydium-position.json.
export const ARRAYS = {
  lower: tickArrayStart(positionConfig.tickLower),
  upper: tickArrayStart(positionConfig.tickUpper),
  lowerAddress: positionConfig.tickArrayLower,
  upperAddress: positionConfig.tickArrayUpper
};

const decimalShift = (a = POOL.decimalsA, b = POOL.decimalsB) => 10 ** (a - b);

export function tickToPrice(tick, decimalsA, decimalsB) {
  return TICK_BASE ** tick * decimalShift(decimalsA, decimalsB);
}

export function priceToTick(price, decimalsA, decimalsB) {
  const tick = Math.log(price / decimalShift(decimalsA, decimalsB)) / Math.log(TICK_BASE);
  // Цены показываются с 6 знаками, поэтому значение, почти равное границе тика,
  // привязываем к ней: 0.897632 → тик -1080, а не -1081.
  const nearest = Math.round(tick);
  return Math.abs(tick - nearest) < 0.01 ? nearest : Math.floor(tick);
}

export function formatPrice(price) {
  if (!Number.isFinite(price)) return '—';
  return price.toFixed(6).replace(/\.?0+$/, '');
}

export function parsePrice(text) {
  const value = String(text).trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(value)) throw Error('Цена должна быть положительным числом.');
  const price = Number(value);
  if (!(price > 0) || !Number.isFinite(price)) throw Error('Цена должна быть больше нуля.');
  return price;
}

export function parseTokenAmount(text, decimals = 6) {
  const value = String(text).trim().replace(',', '.');
  if (!value) return 0n;
  if (!/^\d+(\.\d+)?$/.test(value)) throw Error('Лимит токенов должен быть положительным числом.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw Error('Максимум ' + decimals + ' знаков после запятой.');
  const amount = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (amount > U64_MAX) throw Error('Слишком большой лимит.');
  return amount;
}

export function formatUnits(amount, decimals = 6) {
  if (amount == null) return '—';
  const value = String(amount).padStart(decimals + 1, '0');
  return (value.slice(0, -decimals) + '.' + value.slice(-decimals)).replace(/\.?0+$/, '');
}

// Цены → тики, выровненные по шагу пула. Нижняя граница округляется вниз, верхняя вверх,
// чтобы выбранный пользователем диапазон целиком попал в позицию.
export function selectRange(lowerText, upperText, options = {}) {
  const {spacing = POOL.spacing, arrays = ARRAYS} = options;
  const low = parsePrice(lowerText);
  const high = parsePrice(upperText);
  if (low >= high) throw Error('Нижняя цена должна быть меньше верхней.');
  const tickLower = Math.floor(priceToTick(low) / spacing) * spacing + 0;
  const tickUpper = Math.ceil(priceToTick(high) / spacing) * spacing + 0;
  if (tickLower >= tickUpper) throw Error('Диапазон слишком узкий для шага пула.');
  if (tickArrayStart(tickLower, spacing) !== arrays.lower ||
      tickArrayStart(tickUpper, spacing) !== arrays.upper) {
    const size = spacing * TICKS_PER_ARRAY;
    const bounds = start => formatPrice(tickToPrice(start)) + ' до ' + formatPrice(tickToPrice(start + size - spacing));
    throw Error('Диапазон вне подготовленных массивов тиков: нижняя цена от ' + bounds(arrays.lower) +
      ', верхняя от ' + bounds(arrays.upper) + '.');
  }
  return {tickLower, tickUpper, priceLower:tickToPrice(tickLower), priceUpper:tickToPrice(tickUpper)};
}

export function rangeStatus(tickCurrent, tickLower, tickUpper) {
  if (tickCurrent == null || tickLower == null || tickUpper == null) return 'unknown';
  if (tickCurrent < tickLower) return 'below';
  if (tickCurrent >= tickUpper) return 'above';
  return 'inside';
}

export const STATUS_TEXT = {
  none: 'Позиция не открыта',
  inside: 'В диапазоне — позиция зарабатывает комиссии',
  below: 'Цена ниже диапазона — комиссии не начисляются',
  above: 'Цена выше диапазона — комиссии не начисляются',
  unknown: 'Читаем данные позиции…'
};

const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u128 = (data, offset) =>
  data.getBigUint64(offset, true) + (data.getBigUint64(offset + 8, true) << 64n);

// Raydium PoolState: 8 байт дискриминатора, bump, 7 ключей, 2 decimals, tick_spacing…
export function decodePool(bytes) {
  if (!bytes || bytes.length < 273) throw Error('Неверные данные пула Raydium.');
  const data = view(bytes);
  return {
    decimalsA: data.getUint8(233),
    decimalsB: data.getUint8(234),
    spacing: data.getUint16(235, true),
    liquidity: u128(data, 237),
    sqrtPriceX64: u128(data, 253),
    tickCurrent: data.getInt32(269, true)
  };
}

// Raydium PersonalPositionState: дискриминатор, bump, nft_mint, pool_id, тики, ликвидность…
export function decodePosition(bytes) {
  if (!bytes || bytes.length < 145) throw Error('Неверные данные позиции Raydium.');
  const data = view(bytes);
  return {
    nftMint: bytes.slice(9, 41),
    poolId: bytes.slice(41, 73),
    tickLower: data.getInt32(73, true),
    tickUpper: data.getInt32(77, true),
    liquidity: u128(data, 81),
    feesOwedA: data.getBigUint64(129, true),
    feesOwedB: data.getBigUint64(137, true)
  };
}

export function sqrtPriceToPrice(sqrtPriceX64, decimalsA, decimalsB) {
  const sqrt = Number(sqrtPriceX64) / 2 ** 64;
  return sqrt * sqrt * decimalShift(decimalsA, decimalsB);
}

// Операции подписывает ключ администратора в проверенных скриптах недели 13.
// Без флага --send скрипт только симулирует транзакцию.
const RPC = 'SOLANA_RPC_URL=<Helius Devnet RPC>';
export function positionCommand(kind, params = {}) {
  if (kind === 'open') {
    const {tickLower, tickUpper, amountA = 0n, amountB = 0n} = params;
    if (amountA <= 0n && amountB <= 0n) throw Error('Укажите лимит хотя бы для одного токена.');
    return [RPC, 'TICK_LOWER=' + tickLower, 'TICK_UPPER=' + tickUpper,
      'AMOUNT_A_MAX=' + amountA, 'AMOUNT_B_MAX=' + amountB,
      'node scripts/09-open-position.cjs'].join(' ');
  }
  if (kind === 'collect') return RPC + ' node scripts/13-collect-fees.cjs';
  if (kind === 'close') return RPC + ' SLIPPAGE_BPS=100 node scripts/15-close-old-position.cjs';
  throw Error('Неизвестная операция позиции.');
}

const field = (id, label) => `<div><span>${label}</span><strong data-clmm="${id}">—</strong></div>`;
const panel = `
  <div class="clmm">
    <p class="clmm-status" data-clmm="status" data-state="unknown">${STATUS_TEXT.unknown}</p>
    <div class="clmm-grid">
      ${field('range','Диапазон цен')}${field('price','Текущая цена')}
      ${field('ticks','Тики: текущий / диапазон')}${field('liquidity','Ликвидность')}
      ${field('owed','Начислено к сбору (A / B)')}${field('collected','Собрано в Vault (A / B)')}
    </div>
    <p class="clmm-nft">NFT позиции <span data-clmm="nft">—</span></p>
    <form class="clmm-open" data-clmm="form" novalidate>
      <h3>Открыть позицию</h3>
      <div class="clmm-fields">
        <label>Нижняя цена<input name="lower" inputmode="decimal" value="${formatPrice(tickToPrice(positionConfig.tickLower))}" autocomplete="off"></label>
        <label>Верхняя цена<input name="upper" inputmode="decimal" value="${formatPrice(tickToPrice(positionConfig.tickUpper))}" autocomplete="off"></label>
        <label>Максимум Mint A<input name="amountA" inputmode="decimal" placeholder="0.00" value="3" autocomplete="off"></label>
        <label>Максимум Mint B<input name="amountB" inputmode="decimal" placeholder="0.00" value="5" autocomplete="off"></label>
      </div>
      <small data-clmm="hint"></small>
      <button data-clmm="open">Подготовить открытие</button>
    </form>
    <div class="clmm-actions">
      <button type="button" class="secondary" data-clmm="collect">Собрать комиссии</button>
      <button type="button" class="secondary" data-clmm="close">Закрыть позицию</button>
      <button type="button" class="secondary" data-clmm="reload">Обновить позицию</button>
    </div>
    <div class="clmm-command" data-clmm="output" hidden>
      <p data-clmm="note"></p>
      <code data-clmm="command"></code>
      <button type="button" class="secondary" data-clmm="copy">Скопировать команду</button>
    </div>
  </div>`;

export function mountPosition(root, ctx) {
  void import('./position.css');
  root.innerHTML = panel;
  const el = name => root.querySelector(`[data-clmm="${name}"]`);
  let state = {position:null, pool:null, vault:null};
  let alive = true;
  let version = 0;

  const show = (id, value) => {el(id).textContent = value;};

  function preview() {
    const form = el('form');
    let ready = false;
    try {
      const range = selectRange(form.lower.value, form.upper.value);
      const amountA = parseTokenAmount(form.amountA.value, POOL.decimalsA);
      const amountB = parseTokenAmount(form.amountB.value, POOL.decimalsB);
      if (!amountA && !amountB) throw Error('Укажите лимит хотя бы для одного токена.');
      let hint = 'Тики ' + range.tickLower + ' → ' + range.tickUpper + ' · цена ' +
        formatPrice(range.priceLower) + ' – ' + formatPrice(range.priceUpper);
      const now = state.pool?.tickCurrent;
      if (now != null && rangeStatus(now, range.tickLower, range.tickUpper) !== 'inside') {
        throw Error('Текущая цена вне выбранного диапазона — скрипт откроет позицию только вокруг текущей цены.');
      }
      if (state.position) hint = 'Сначала закройте текущую позицию. ' + hint;
      else ready = true;
      show('hint', hint);
      el('hint').classList.remove('error');
      return ready ? {...range, amountA, amountB} : null;
    } catch (e) {
      show('hint', e.message);
      el('hint').classList.add('error');
      return null;
    } finally {
      el('open').disabled = !ready;
    }
  }

  function render() {
    const {position, pool, vault} = state;
    const status = !vault ? 'unknown' : !position ? 'none'
      : rangeStatus(pool?.tickCurrent, position.tickLower, position.tickUpper);
    el('status').dataset.state = status;
    show('status', STATUS_TEXT[status]);
    show('price', pool ? formatPrice(sqrtPriceToPrice(pool.sqrtPriceX64, pool.decimalsA, pool.decimalsB)) : '—');
    show('range', position ? formatPrice(tickToPrice(position.tickLower)) + ' – ' +
      formatPrice(tickToPrice(position.tickUpper)) : '—');
    show('ticks', (pool ? pool.tickCurrent : '—') + ' / ' +
      (position ? position.tickLower + ' → ' + position.tickUpper : '—'));
    show('liquidity', position ? position.liquidity.toString() : '—');
    show('owed', position ? formatUnits(position.feesOwedA, POOL.decimalsA) + ' / ' +
      formatUnits(position.feesOwedB, POOL.decimalsB) : '—');
    show('collected', vault ? formatUnits(vault.feesCollectedA?.toString(), POOL.decimalsA) + ' / ' +
      formatUnits(vault.feesCollectedB?.toString(), POOL.decimalsB) : '—');
    show('nft', position ? state.nft : 'нет');
    el('collect').disabled = el('close').disabled = !position;
    preview();
  }

  async function load() {
    const id = ++version;
    el('reload').disabled = true;
    try {
      const {PublicKey} = await import('@solana/web3.js');
      const {vault} = await ctx.authorize();
      const clmm = new PublicKey(POOL.program);
      const poolInfo = await ctx.connection.getAccountInfo(new PublicKey(POOL.id), 'confirmed');
      if (!poolInfo || !poolInfo.owner.equals(clmm)) throw Error('Пул Raydium не найден в Devnet.');
      const pool = decodePool(poolInfo.data);
      let position = null;
      let nft = null;
      if (!vault.positionNftMint.equals(PublicKey.default)) {
        nft = vault.positionNftMint.toBase58();
        const address = PublicKey.findProgramAddressSync(
          [new TextEncoder().encode('position'), vault.positionNftMint.toBytes()], clmm)[0];
        const info = await ctx.connection.getAccountInfo(address, 'confirmed');
        if (!info || !info.owner.equals(clmm)) throw Error('Аккаунт позиции Raydium не найден.');
        position = decodePosition(info.data);
        if (!new PublicKey(position.poolId).equals(new PublicKey(POOL.id))) {
          throw Error('Позиция Vault относится к другому пулу.');
        }
      }
      if (!alive || id !== version) return;
      state = {vault, pool, position, nft};
      render();
    } catch (e) {
      if (alive && id === version) {
        show('status', 'Ошибка чтения позиции: ' + (e?.message ?? e));
        el('status').dataset.state = 'error';
      }
    } finally {
      if (alive && id === version) el('reload').disabled = false;
    }
  }

  function present(kind, params) {
    try {
      const notes = {
        open: 'Откроет позицию Vault в выбранном диапазоне.',
        collect: 'Заберёт начисленные комиссии в Vault, ликвидность останется в пуле.',
        close: 'Выведет всю ликвидность и комиссии в Vault и сожжёт NFT позиции.'
      };
      show('command', positionCommand(kind, params));
      show('note', notes[kind] + ' Команда запускает симуляцию; для отправки добавьте --send. ' +
        'Подпись — ключ администратора (~/.config/solana/id.json).');
      el('output').hidden = false;
    } catch (e) {
      show('hint', e.message);
    }
  }

  el('form').addEventListener('input', preview);
  el('form').addEventListener('submit', event => {
    event.preventDefault();
    const params = preview();
    if (params) present('open', params);
  });
  el('collect').onclick = () => present('collect');
  el('close').onclick = () => {
    if (confirm('Закрыть позицию Vault? Вся ликвидность вернётся в Vault.')) present('close');
  };
  el('reload').onclick = () => void load();
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(el('command').textContent);
      el('copy').textContent = 'Скопировано';
    } catch {
      el('copy').textContent = 'Выделите команду вручную';
    }
    setTimeout(() => {if (alive) el('copy').textContent = 'Скопировать команду';}, 2000);
  };

  render();
  void load();
  const timer = setInterval(() => {if (!document.hidden) void load();}, 30000);
  return () => {alive = false; clearInterval(timer);};
}

export default mountPosition;
