import {adminPanel} from './admin.js';

const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  shield: '<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5Z"/><path d="m9 12 2 2 4-4"/>',
  wallet: '<path d="M19 8V4a1 1 0 0 0-1-1L5 6a2 2 0 0 0 0 4h15v10H5a2 2 0 0 1-2-2V8"/><path d="M21 13h-4a2 2 0 0 0 0 4h4z"/>',
  strategy: '<path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/>',
  arrow: '<path d="M12 4v16m-7-7 7 7 7-7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/>',
  history: '<path d="M3 5v5h5M3 10a9 9 0 1 1 2 8m7-11v5l3 2"/>'
};
const icon = name => `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24"
  fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"
  stroke-linejoin="round">${icons[name]}</svg>`;
const metric = (id,label) => `<div><span>${label}</span><strong id="${id}">—</strong></div>`;

export const layout = `
<header>
  <b class="brand">Liquidity Vault</b>
  <nav>
    <a href="#dashboard">${icon('overview')}Обзор</a>
    <a href="#admin">${icon('shield')}Администратор</a>
  </nav>
  <span class="network">Solana Devnet</span>
  <button id="connect">Подключить Phantom</button>
</header>
<div class="title"><h1 id="title"></h1><button id="refresh">Обновить</button></div>
<div class="pair summary">
  <section class="hero">
    <h2>Свободно в Vault · Mint A</h2>
    <strong id="tokens">—</strong>
    <div>Свободно Mint B · <b id="freeB">—</b></div>
    <div class="grid">${metric('supply','Выпущено shares')}${metric('price','Токенов за share')}</div>
    <footer>
      <span>${icon('shield')}Vault <b id="mode"></b></span>
      <span>${icon('strategy')}Стратегия <b id="strategy"></b></span>
    </footer>
  </section>
  <section class="wallet">
    <h2>${icon('wallet')}Мой кошелёк</h2>
    <p id="user-view"></p>
    <div class="grid">
      ${metric('balance','Mint A')}${metric('shares','Мои shares')}${metric('fraction','Доля в Vault')}
      ${metric('sol','SOL')}${metric('estimate','Оценка в Mint A')}
    </div>
    <button id="card" disabled>Создать карточку</button>
  </section>
</div>
<p id="load" role="status"></p>
<div aria-live="polite" id="result">
  ${icon('info')}<span id="status">Подтверждайте операции в Phantom в режиме Devnet.</span>
  <a id="tx" target="_blank" rel="noopener" hidden>Транзакция в Explorer ↗</a>
</div>
<div id="dashboard">
  <div class="pair">
    ${['deposit','withdraw'].map((kind,i) => `<form id="${kind}">
      <h2><span class="direction">${icon('arrow')}</span>${i?'Вывод':'Депозит'}</h2>
      <label>${i?'Количество shares':'Сумма в токенах'}
        ${i?'':'<span class="fee">Комиссия 1%</span>'}
        <input inputmode="decimal" placeholder="0.00" autocomplete="off" maxlength="28">
      </label>
      <small></small><button disabled>${i?'Вывести':'Внести'}</button>
    </form>`).join('')}
  </div>
  <section class="activity">
    <h2>${icon('history')}Последние операции Vault</h2>
    <div class="columns" aria-hidden="true">
      <span>Операция</span><span>Сумма</span><span>Статус</span><span>Дата и время</span><span>Ссылка</span>
    </div>
    <div id="history">Загрузка истории…</div>
  </section>
</div>
<div id="admin" hidden>${adminPanel}</div>
<footer class="links">
  <div>Vault <a id="vault-address" target="_blank" rel="noopener"></a></div>
  <div>Программа <a id="program" target="_blank" rel="noopener"></a></div>
</footer>`;
