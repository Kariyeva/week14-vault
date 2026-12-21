import { updateSwapAdmin } from './swap/admin.js';
import { PublicKey } from '@solana/web3.js';
import { explorer, getUser, getVault, runAction, vaultAddress } from './client.js';
import { checkedQuote, format, parseAmount, withdrawQuote } from './math.js';

document.querySelector('#app').innerHTML = `
  <header><div><div class="muted">SOLANA DEVNET · НЕДЕЛЯ 14</div><h1>Liquidity Vault</h1></div>
  <button id="connect">Подключить Phantom</button></header>
  <section><h2>Состояние vault</h2><p><a id="vault-address" target="_blank" rel="noopener"></a></p><p id="vault-view">Читаем данные Devnet…</p></section>
  <section><h2>Мой кошелёк</h2><p id="user-view">Подключите Phantom в режиме Devnet.</p>
  <button id="card" disabled>Создать карточку</button> <button id="refresh">Обновить</button></section>
  <div class="actions">
    <form id="deposit"><h2>Депозит</h2><label>Сумма в тестовых токенах<input inputmode="decimal" placeholder="10" autocomplete="off"></label><small></small><button disabled>Внести</button></form>
    <form id="withdraw"><h2>Вывод</h2><label>Количество shares<input inputmode="decimal" placeholder="4" autocomplete="off"></label><small></small><button disabled>Вывести</button></form>
  </div><section aria-live="polite" id="result"><span id="status">Операции подписываются в Phantom.</span> <a id="tx" target="_blank" rel="noopener" hidden>Транзакция в Explorer</a></section>`;
const $ = id => document.getElementById(id);
$('vault-address').href = explorer('address',vaultAddress.toBase58());
$('vault-address').textContent = vaultAddress.toBase58();
const forms = ['deposit','withdraw'];
const phantom = () => window.phantom?.solana;
let address, vault, user, busy = false, refreshing = false, epoch = 0;
const err = e => String(e?.message || e).replace(/https?:\/\/\S+/g,'[RPC URL]');
function status(message, signature) {
  $('status').textContent = message;
  if (signature) $('tx').href = explorer('tx',signature);
  $('tx').hidden = !signature;
}
function render() {
  $('connect').textContent = address ? 'Отключить Phantom' : 'Подключить Phantom';
  $('connect').disabled = busy;
  $('refresh').disabled = busy || refreshing;
  $('vault-view').textContent = vault ? [
    'Учтено токенов: ' + format(vault.totalTokens),
    'Выпущено shares: ' + format(vault.totalShares),
    'Цена 1 share: ' + (vault.totalShares ? format(withdrawQuote(1_000_000n,vault.totalTokens,vault.totalShares)) : '—'),
    vault.swapActive ? 'Депозит и вывод отключены: средства в рынке.' :
      (vault.paused ? 'Депозиты на паузе.' : 'Обычный режим.')
  ].join(' · ') : 'Демо-vault ещё не настроен или недоступен.';
  $('user-view').textContent = !address ? 'Подключите Phantom в режиме Devnet.' : !user ?
    address.toBase58() + ' · Балансы пока недоступны.' : [
      address.toBase58(), 'SOL: '+format(BigInt(user.sol),9), 'Токены: '+format(user.balance),
      'Shares: '+format(user.shares), 'Их расчётная стоимость: '+format(withdrawQuote(user.shares,vault.totalTokens,vault.totalShares)),
      user.card ? 'Карточка создана' : 'Карточки пока нет'
    ].join(' · ');
  $('card').disabled = busy || refreshing || !vault || !user || !!user.card;
  for (const kind of forms) {
    let hint = 'Введите сумму.';
    let ready = false;
    try {
      if (!vault || !user) throw Error('Сначала подключите кошелёк и загрузите vault.');
      const field = $(kind).querySelector('input');
      if (field.value.trim()) {
        const quote = checkedQuote(kind,parseAmount(field.value),vault,user);
        hint = kind === 'deposit' ? 'Получите ≈ '+format(quote.shares)+' shares · комиссия '+format(quote.fee) :
          'Получите ≈ '+format(quote.tokens)+' токенов';
        ready = true;
      }
    } catch(e) {hint = err(e);}
    $(kind).querySelector('small').textContent = hint;
    $(kind).querySelector('button').disabled = busy || refreshing || !ready;
  }
  updateSwapAdmin(address, phantom(), refresh);
}
async function refresh() {
  const id = ++epoch;
  refreshing = true;
  render();
  try {
    const state = await getVault();
    const walletState = state && address ? await getUser(address,state) : null;
    if (id !== epoch) return;
    vault = state;
    user = walletState;
  } catch(e) {
    if (id === epoch) {
      vault = user = null;
      throw e;
    }
  } finally {
    if (id === epoch) {refreshing = false; render();}
  }
}
async function changeAccount(key) {
  address = key ? new PublicKey(key.toBase58()) : null;
  user = null;
  await refresh();
}
$('connect').onclick = async () => {
  try {
    const wallet = phantom();
    if (!wallet?.isPhantom) throw Error('Откройте сайт в браузере с расширением Phantom.');
    if (address) {await wallet.disconnect(); await changeAccount(null);}
    else {
      const {publicKey} = await wallet.connect();
      await changeAccount(publicKey);
      status('Кошелёк подключён.');
    }
  } catch(e) {status(err(e));}
};
phantom()?.on('accountChanged', key => {changeAccount(key).catch(e => status(err(e)));});
phantom()?.on('disconnect', () => {changeAccount(null).catch(e => status(err(e)));});
$('refresh').onclick = () => refresh().catch(e => status(err(e)));
async function submit(kind) {
  if (busy || !address || !vault || !user) return;
  busy = true;
  render();
  let signature;
  try {
    status('Подтвердите действие в Phantom.');
    const input = kind === 'card' ? null : $(kind).querySelector('input');
    await runAction(phantom(),address,kind,input ? parseAmount(input.value) : 0n, sent => {
      signature = sent;
      status('Транзакция отправлена, ждём подтверждения…',sent);
    });
    if(input) input.value='';
    status(({card:'Карточка создана.',deposit:'Депозит подтверждён.',withdraw:'Вывод подтверждён.'})[kind],signature);
    try {await refresh();} catch {status('Операция подтверждена. Нажмите «Обновить», чтобы увидеть новые балансы.',signature);}
  } catch(e) {
    status(signature ? 'Проверьте отправленную транзакцию в Explorer: '+err(e) : err(e),signature);
  } finally {busy=false;render();}
}
$('card').onclick = () => submit('card');
for(const kind of forms) {
  $(kind).onsubmit = e => {e.preventDefault(); if (!$(kind).querySelector('button').disabled) void submit(kind);};
  $(kind).oninput = render;
}
refresh().catch(e => status(err(e)));
setInterval(() => {if(!busy && !refreshing) refresh().catch(() => {});},20000);
