import {adminPanel} from './admin.js';

const metric = (id,label) => `<div><span>${label}</span><strong id="${id}">—</strong></div>`;
export const layout = `
<header><b><i></i>Liquidity Vault</b>
<nav><a href="#dashboard">Обзор</a><a href="#admin">Администратор</a></nav>
<span class="network">Solana Devnet</span><button id="connect">Подключить Phantom</button></header>
<div class="title"><h1 id="title"></h1><button id="refresh">Обновить</button></div>
<div class="pair">
<section class="hero">
  <span>Общий баланс Vault · токены</span><strong id="tokens">—</strong>
  <div class="grid">${metric('supply','Выпущено shares')}${metric('price','Токенов за share')}</div>
  <footer>Vault <b id="mode"></b> &nbsp; Стратегия <b id="strategy"></b></footer>
</section>
<section><h2>Мой кошелёк</h2><p id="user-view"></p>
  <div class="grid">${metric('balance','Токены')}${metric('shares','Мои shares')}${metric('fraction','Доля в Vault')}
  ${metric('sol','SOL')}${metric('estimate','Стоимость в токенах')}<button id="card" disabled>Создать карточку</button></div>
</section></div>
<p id="load" role="status"></p>
<p aria-live="polite" id="result"><span id="status">Подтверждайте операции в Phantom в режиме Devnet.</span>
<a id="tx" target="_blank" rel="noopener" hidden>Транзакция в Explorer ↗</a></p>
<div id="dashboard">
<div class="pair">
${['deposit','withdraw'].map((kind,i) => `<form id="${kind}"><h2>${i?'Вывод':'Депозит'}</h2>
<label>${i?'Количество shares':'Сумма в токенах · комиссия 1%'}
<input inputmode="decimal" placeholder="0.00" autocomplete="off" maxlength="28"></label>
<small></small><button disabled>${i?'Вывести':'Внести'}</button></form>`).join('')}
</div>
<section><h2>Последние операции Vault</h2><div id="history">Загрузка истории…</div></section>
</div>
<div id="admin" hidden>${adminPanel}</div>
<footer>Vault <a id="vault-address" target="_blank" rel="noopener"></a>
Программа <a id="program" target="_blank" rel="noopener"></a></footer>`;
