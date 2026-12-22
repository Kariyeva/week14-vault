// Неделя 13 — позиция Raydium CLMM: состояние, ценовой диапазон, комиссии.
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
  // priceToTick normally floors. An upper price just above an aligned tick must round up.
  const upper = priceToTick(high);
  const tickUpper = Math.ceil((upper + (high > Number(formatPrice(tickToPrice(upper))) ? 1 : 0)) / spacing) * spacing + 0;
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

// Сохранено для совместимости со скриптами Асии. Панель работает через Phantom.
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

export function suggestedRange(tick) {
  const step = POOL.spacing;
  const center = Math.floor(tick / step) * step;
  const lower = Math.min(-step, Math.max(ARRAYS.lower, center - step));
  const upper = Math.max(0, Math.min(ARRAYS.upper + step * (TICKS_PER_ARRAY - 1), center + 2 * step));
  if (rangeStatus(tick,lower,upper) !== 'inside') throw Error('Цена вне подготовленных массивов тиков.');
  return [lower, upper].map(t => formatPrice(tickToPrice(t)));
}

const field = (id, label) => `<div><span>${label}</span><strong data-clmm="${id}">—</strong></div>`;
const panel = `
  <div class="clmm">
    <div class="clmm-identity">
      <div>Vault недели 13 · Mint A <a target="_blank" rel="noopener" data-clmm="vault"></a></div>
      <div>Администратор <span data-clmm="admin">—</span></div>
      <div data-clmm="access"></div>
    </div>
    <p class="clmm-status" data-clmm="status" data-state="unknown">${STATUS_TEXT.unknown}</p>
    <div class="clmm-grid">
      ${field('range','Диапазон цен')}${field('price','Текущая цена')}
      ${field('ticks','Тики: текущий / диапазон')}${field('liquidity','Ликвидность')}
      ${field('owed','Учтено в позиции (A / B)')}${field('collected','Собрано в Vault (A / B)')}
      ${field('balances','Доступно в Vault (A / B)')}
    </div>
    <p class="clmm-nft">NFT позиции <span data-clmm="nft">—</span></p>
    <form class="clmm-open" data-clmm="form" novalidate>
      <h3 data-clmm="heading">Открыть позицию</h3>
      <button class="secondary" type="button" data-clmm="suggest">Диапазон вокруг текущей цены</button>
      <div class="clmm-fields">
        <label>Нижняя цена<input name="lower" inputmode="decimal" value="${formatPrice(tickToPrice(positionConfig.tickLower))}" autocomplete="off"></label>
        <label>Верхняя цена<input name="upper" inputmode="decimal" value="${formatPrice(tickToPrice(positionConfig.tickUpper))}" autocomplete="off"></label>
        <label>Максимум Mint A<input name="amountA" inputmode="decimal" placeholder="0.00" value="3" autocomplete="off"></label>
        <label>Максимум Mint B<input name="amountB" inputmode="decimal" placeholder="0.00" value="5" autocomplete="off"></label>
      </div>
      <small data-clmm="hint"></small>
      <button data-clmm="open">Открыть в Phantom</button>
    </form>
    <div class="clmm-actions">
      <button type="button" class="secondary" data-clmm="collect">Собрать комиссии</button>
      <button type="button" class="secondary" data-clmm="close">Закрыть позицию</button>
      <button type="button" class="secondary" data-clmm="reload">Обновить позицию</button>
    </div>
    <div class="clmm-result" role="status">
      <span data-clmm="note"></span>
      <a data-clmm="tx" target="_blank" rel="noopener" hidden>Транзакция в Explorer ↗</a>
    </div>
  </div>`;

export function mountPosition(root, ctx) {
  void import('./position.css');
  root.innerHTML = panel;
  const el = name => root.querySelector(`[data-clmm="${name}"]`);
  let state = {position:null, pool:null, vault:null};
  let alive = true;
  let busy = false;
  let loading = false;
  const explorer = (kind, id) => 'https://explorer.solana.com/' + kind + '/' + id + '?cluster=devnet';
  el('vault').href = explorer('address',ctx.vaultAddress);
  el('vault').textContent = ctx.vaultAddress.toBase58();
  const hasAccess = () => {
    const wallet = ctx.getWallet();
    return Boolean(state.vault && wallet?.isPhantom && wallet.publicKey?.equals(state.vault.admin));
  };
  const message = e => e?.code === 4001 || /user rejected/i.test(e?.message)
    ? 'Запрос отменён в Phantom.' : String(e?.message ?? e).replace(/https?:\/\/\S+/g, '[RPC]');

  const show = (id, value) => {el(id).textContent = value;};

  function preview() {
    const form = el('form');
    let ready = false;
    try {
      const range = selectRange(form.lower.value, form.upper.value);
      const amountA = parseTokenAmount(form.amountA.value, POOL.decimalsA);
      const amountB = parseTokenAmount(form.amountB.value, POOL.decimalsB);
      if (!amountA) throw Error('Укажите лимит Mint A для расчёта ликвидности.');
      if (state.vault?.paused) throw Error('Vault на паузе. Открытие недоступно.');
      if (!state.position && state.balances && (amountA > state.balances[0] || amountB > state.balances[1]))
        throw Error('Лимиты превышают баланс Vault.');
      let hint = 'Тики ' + range.tickLower + ' → ' + range.tickUpper + ' · цена ' +
        formatPrice(range.priceLower) + ' – ' + formatPrice(range.priceUpper);
      const now = state.pool?.tickCurrent;
      if (now != null && rangeStatus(now, range.tickLower, range.tickUpper) !== 'inside') {
        throw Error('Текущая цена вне выбранного диапазона.');
      }
      if (state.position) {
        if (state.position.tickLower === range.tickLower && state.position.tickUpper === range.tickUpper)
          throw Error('Для ребалансировки измените диапазон.');
        hint += '. Закрытие и открытие выполняются вместе. Допуск при закрытии 1%.';
      }
      ready = hasAccess() && !busy && !loading;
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
    show('nft', position ? state.nft : vault ? 'нет' : '—');
    show('admin', vault?.admin.toBase58() ?? '—');
    show('balances', state.balances?.map(v => formatUnits(v)).join(' / ') ?? '—');
    show('heading', position ? 'Ребалансировка позиции' : 'Открыть позицию');
    show('open', position ? 'Ребалансировать в Phantom' : 'Открыть в Phantom');
    ctx.onState?.(state);
    updateAccess();
  }

  function updateAccess() {
    const allowed = hasAccess();
    show('access', !state.vault ? 'Действия недоступны' : allowed ?
      'Администратор CLMM' : 'Только просмотр. Подключите Phantom администратора CLMM.');
    el('collect').disabled = el('close').disabled = !allowed || !state.position || busy || loading;
    el('reload').disabled = busy || loading;
    el('suggest').disabled = busy || loading || !state.pool;
    for (const field of el('form').querySelectorAll('input')) field.disabled = busy;
    ctx.onState?.(state);
    preview();
  }

  function applyRange(range) {
    if (!canSimulate()) throw Error('Для применения диапазона нужен администраторский Phantom.');
    const form = el('form');
    form.lower.value = range.lowerText;
    form.upper.value = range.upperText;
    form.dispatchEvent(new Event('input', {bubbles:true}));
    form.scrollIntoView({behavior:'smooth', block:'center'});
  }

  async function simulateRebalance() {
    if (!canSimulate()) throw Error('Предварительная симуляция доступна администратору при открытой позиции.');
    const params = preview();
    if (!params) throw Error(el('hint').textContent || 'Проверьте параметры диапазона.');
    busy = true;
    updateAccess();
    try {
      const current = await ctx.readPosition(ctx.connection, state.slot);
      if (current.nft !== state.nft || !current.position) {
        throw Error('Позиция изменилась. Обновите данные перед симуляцией.');
      }
      state = current;
      render();
      return await ctx.simulateRebalance(ctx.connection, current, 'rebalance', params);
    } finally {
      busy = false;
      if (alive) updateAccess();
    }
  }

  function canSimulate() {
    return Boolean(state.position && hasAccess() && !busy && !loading);
  }

  async function load(minContextSlot) {
    if (!alive || loading) return;
    loading = true;
    updateAccess();
    let failure;
    try {
      state = await ctx.readPosition(ctx.connection, minContextSlot);
    } catch (e) {
      state = {};
      failure = message(e);
    } finally {
      loading = false;
      if (alive) {
        render();
        if (failure) {
          show('status', 'Ошибка чтения позиции. ' + failure);
          el('status').dataset.state = 'error';
        }
      }
    }
  }

  const actions = {
    collect:'Собрать комиссии', close:'Закрыть позицию', open:'Открыть позицию',
    rebalance:'Закрыть позицию и открыть новую в одной транзакции'
  };
  function note(text, tone = '') {
    show('note', text);
    el('note').className = tone;
  }
  async function submit(kind, params) {
    if (!alive || busy || loading || !hasAccess()) return;
    busy = true;
    updateAccess();
    el('tx').hidden = true;
    note('Симуляция в Devnet…');
    const pair = values => values.map(v => formatUnits(v)).join(' / ');
    function approve(plan, gains) {
      const lines = [actions[kind] + '?', 'Devnet · Vault ' + ctx.vaultAddress];
      if (plan.minima) lines.push('Минимум A / B без комиссий при закрытии (допуск 1%) — ' + pair(plan.minima));
      if (kind === 'collect') lines.push('Ожидаемые комиссии A / B — ' + pair(gains));
      if (params) lines.push('Новые тики ' + params.tickLower + ' → ' + params.tickUpper,
        'Максимум A / B — ' + pair([params.amountA,params.amountB]));
      lines.push('Остаток A / B по симуляции — ' + pair(plan.result.balances));
      if (location.hash !== '#admin' || !confirm(lines.join('\n'))) return false;
      note('Подтвердите транзакцию в Phantom.');
      return true;
    }
    let confirmation;
    try {
      confirmation = await ctx.runOperation(ctx,state,kind,params,approve,signature => {
        el('tx').href = explorer('tx',signature);
        el('tx').hidden = false;
        note('Отправлено. Ждём подтверждения Devnet…');
      });
      note('Транзакция подтверждена. Обновляем позицию…','success');
    } catch (e) {
      note(message(e) + (el('tx').hidden ? '' : ' Проверьте статус в Explorer перед повтором.'),'error');
    } finally {
      await load(confirmation?.slot);
      if (confirmation) {
        const updated = state.vault?.positionNftMint.equals(confirmation.expected);
        note(updated ? 'Операция подтверждена. Позиция обновлена.' :
          'Подтверждено. Проверьте NFT в Explorer и обновите позицию.', updated ? 'success' : '');
        try { await ctx.refresh(confirmation.slot); } catch { /* Dashboard reports its own RPC errors. */ }
      }
      busy = false;
      if (alive) updateAccess();
    }
  }

  el('form').addEventListener('input', preview);
  el('form').addEventListener('submit', event => {
    event.preventDefault();
    const params = preview();
    if (params) void submit(state.position ? 'rebalance' : 'open', params);
  });
  el('suggest').onclick = () => {
    try {
      const form = el('form');
      [form.lower.value, form.upper.value] = suggestedRange(state.pool.tickCurrent);
      preview();
    } catch (e) { note(message(e),'error'); }
  };
  el('collect').onclick = () => void submit('collect');
  el('close').onclick = () => void submit('close');
  const reload = () => {
    if (!busy && !document.hidden && location.hash === '#admin') void load();
  };
  el('reload').onclick = reload;
  window.addEventListener('hashchange',reload);
  const refresh = document.getElementById('refresh');
  refresh.addEventListener('click',reload);
  render();
  reload();
  const timer = setInterval(reload,30000);
  const dispose = () => {
    alive = false;
    clearInterval(timer);
    window.removeEventListener('hashchange',reload);
    refresh.removeEventListener('click',reload);
  };
  dispose.updateAccess = updateAccess;
  dispose.reload = load;
  dispose.getState = () => state;
  dispose.canSimulate = canSimulate;
  dispose.applyRange = applyRange;
  dispose.simulateRebalance = simulateRebalance;
  return dispose;
}

export default mountPosition;
