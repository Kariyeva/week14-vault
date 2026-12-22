import {
  ARRAYS, POOL, formatPrice, formatUnits, sqrtPriceToPrice, tickToPrice
} from './position.js';

const TICKS_PER_ARRAY = 60;

export function rebalanceSignal(tick, position, spacing = POOL.spacing) {
  if (!Number.isInteger(tick) || !position) return {state:'unknown'};
  const {tickLower, tickUpper} = position;
  if (tick < tickLower || tick >= tickUpper) {
    return {state:'outside', side:tick < tickLower ? 'lower' : 'upper'};
  }
  const threshold = Math.max(1, Math.min(spacing, Math.ceil((tickUpper - tickLower) * 0.1)));
  if (tick - tickLower <= threshold) return {state:'near-lower', distance:tick - tickLower};
  if (tickUpper - tick <= threshold) return {state:'near-upper', distance:tickUpper - tick};
  return {state:'inside'};
}

export function proposeRange(tick, position, options = {}) {
  const {spacing = POOL.spacing, arrays = ARRAYS} = options;
  if (!Number.isInteger(tick) || spacing <= 0) throw Error('Нет актуального тика пула.');

  const size = spacing * TICKS_PER_ARRAY;
  const minLower = arrays.lower;
  const maxLower = arrays.lower + size - spacing;
  const minUpper = arrays.upper;
  const maxUpper = arrays.upper + size - spacing;
  const oldWidth = position ? position.tickUpper - position.tickLower : 0;
  const width = Math.max(spacing * 4, Math.ceil(oldWidth / spacing) * spacing);
  const floor = value => Math.floor(value / spacing) * spacing;
  const ceil = value => Math.ceil(value / spacing) * spacing;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  let tickLower = clamp(floor(tick - width / 2), minLower, maxLower);
  let tickUpper = clamp(ceil(tick + width / 2), minUpper, maxUpper);
  if (tickLower > tick) tickLower = clamp(floor(tick), minLower, maxLower);
  if (tickUpper <= tick) tickUpper = clamp(floor(tick) + spacing, minUpper, maxUpper);
  if (tickLower > tick || tickUpper <= tick || tickLower >= tickUpper) {
    throw Error('Текущая цена вне подготовленных массивов тиков пула.');
  }

  return {
    tickLower,
    tickUpper,
    priceLower:tickToPrice(tickLower),
    priceUpper:tickToPrice(tickUpper),
    lowerText:formatPrice(tickToPrice(tickLower)),
    upperText:formatPrice(tickToPrice(tickUpper))
  };
}

export function mountSmartAssistant(root, positionPanel) {
  root.innerHTML = `
    <div class="smart-assistant">
      <p class="smart-signal" data-assistant="signal" data-state="unknown" role="status">Читаем позицию Devnet…</p>
      <div class="smart-readings">
        <div><span>Текущая цена</span><strong data-assistant="price">—</strong></div>
        <div><span>Активный диапазон</span><strong data-assistant="range">—</strong></div>
      </div>
      <div class="smart-scale" data-assistant="scale" role="img" aria-label="Положение цены в активном диапазоне">
        <span class="smart-scale-track"></span><i data-assistant="marker"></i>
      </div>
      <div class="smart-scale-labels"><span data-assistant="lower">—</span>
        <span>Цена пула</span><span data-assistant="upper">—</span></div>
      <p class="smart-warning" data-assistant="warning" role="status" hidden></p>
      <p class="smart-suggestion" data-assistant="suggestion">Предлагаемый диапазон: —</p>
      <div class="smart-actions">
        <button type="button" class="secondary" data-assistant="apply" disabled>Применить к форме</button>
        <button type="button" data-assistant="simulate" disabled>Предварительная симуляция</button>
      </div>
      <p class="smart-feedback" data-assistant="feedback" role="status" aria-live="polite"></p>
    </div>`;

  const el = name => root.querySelector(`[data-assistant="${name}"]`);
  let proposal = null;

  function update(state) {
    const position = state?.position;
    const pool = state?.pool;
    const signal = rebalanceSignal(pool?.tickCurrent, position);
    const labels = {
      unknown:['Данные позиции недоступны','unknown'],
      inside:['Цена в активном диапазоне','inside'],
      'near-lower':['Цена приближается к нижней границе','near'],
      'near-upper':['Цена приближается к верхней границе','near'],
      outside:['Цена вышла ниже диапазона','outside']
    };
    if (signal.state === 'outside' && signal.side === 'upper') labels.outside[0] = 'Цена вышла выше диапазона';
    const [label,tone] = position ? labels[signal.state] : ['Открытая позиция не найдена','unknown'];
    el('signal').textContent = label;
    el('signal').dataset.state = tone;
    el('price').textContent = pool ? formatPrice(
      sqrtPriceToPrice(pool.sqrtPriceX64, pool.decimalsA, pool.decimalsB)) : '—';
    el('range').textContent = position ? formatPrice(tickToPrice(position.tickLower)) + ' – ' +
      formatPrice(tickToPrice(position.tickUpper)) : '—';
    el('lower').textContent = position ? formatPrice(tickToPrice(position.tickLower)) : '—';
    el('upper').textContent = position ? formatPrice(tickToPrice(position.tickUpper)) : '—';

    const warning = signal.state === 'near-lower' ? 'Цена близка к нижней границе. Проверьте предложенный диапазон.' :
      signal.state === 'near-upper' ? 'Цена близка к верхней границе. Проверьте предложенный диапазон.' :
      signal.state === 'outside' ? 'Позиция вне активного диапазона и не получает комиссии.' : '';
    el('warning').textContent = warning;
    el('warning').hidden = !warning;

    proposal = null;
    if (pool && position) {
      const lower = position.tickLower;
      const upper = position.tickUpper;
      const percent = Math.max(0, Math.min(100,
        (pool.tickCurrent - lower) / (upper - lower) * 100));
      el('marker').style.left = percent + '%';
      el('marker').dataset.state = signal.state === 'outside' ? 'outside' : tone;
      el('scale').setAttribute('aria-label', label + '. Цена ' + el('price').textContent +
        ', диапазон ' + el('range').textContent);
      try {
        proposal = proposeRange(pool.tickCurrent, position);
        el('suggestion').textContent = 'Предлагаемый диапазон: ' + proposal.lowerText + ' – ' + proposal.upperText;
      } catch (error) {
        el('suggestion').textContent = error.message;
      }
    } else {
      el('marker').style.left = '50%';
      el('marker').dataset.state = 'unknown';
      el('scale').setAttribute('aria-label', 'Положение цены недоступно без открытой позиции');
      el('suggestion').textContent = 'Предлагаемый диапазон: —';
    }
    const allowed = Boolean(proposal && positionPanel.canSimulate());
    el('apply').disabled = !allowed;
    el('simulate').disabled = !allowed;
  }

  el('apply').addEventListener('click', () => {
    try {
      positionPanel.applyRange(proposal);
      el('feedback').textContent = 'Диапазон перенесён в форму ребалансировки. Проверьте лимиты перед симуляцией.';
      el('feedback').className = 'smart-feedback';
    } catch (error) {
      el('feedback').textContent = error.message;
      el('feedback').className = 'smart-feedback error';
    }
  });

  el('simulate').addEventListener('click', async () => {
    el('feedback').textContent = 'Симуляция в Devnet…';
    el('feedback').className = 'smart-feedback';
    try {
      const plan = await positionPanel.simulateRebalance();
      el('feedback').textContent = 'Симуляция успешна. Остатки A / B: ' +
        plan.result.balances.map(value => formatUnits(value)).join(' / ') +
        ' · ' + plan.result.units + ' compute units. Транзакция не отправлена.';
      el('feedback').className = 'smart-feedback success';
    } catch (error) {
      el('feedback').textContent = String(error?.message ?? error).replace(/https?:\/\/\S+/g, '[RPC]');
      el('feedback').className = 'smart-feedback error';
    }
  });

  return {update};
}