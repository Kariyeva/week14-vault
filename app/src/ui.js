import { updateSwapAdmin } from './swap/admin.js';
import { PublicKey } from '@solana/web3.js';
import { explorer, getUser, getVault, runAction, vaultAddress } from './client.js';
import { checkedQuote, format, parseAmount } from './math.js';

import {layout} from './layout.js';
import {updateAdmin} from './admin.js';
import {metrics, activityFields} from './dashboard.js';
import {recentActivity, programAddress} from './client.js';

document.querySelector('#app').innerHTML = layout;
function route() {
  const admin = location.hash === '#admin';
  $('dashboard').hidden = admin;
  $('admin').hidden = !admin;
  $('title').textContent = admin ? 'Администратор' : 'Обзор хранилища';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('active', a.hash === (admin ? '#admin' : '#dashboard')));
}
window.addEventListener('hashchange',route);
const $ = id => document.getElementById(id);
$('vault-address').href = explorer('address',vaultAddress.toBase58());
$('vault-address').textContent = vaultAddress.toBase58();
$('program').href = explorer('address',programAddress);
$('program').textContent = programAddress;
route();

let historyVersion = 0;
async function showHistory() {
  const version = ++historyVersion;
  const list = $('history');
  try {
    const rows = await recentActivity();
    if (version !== historyVersion) return;
    list.textContent = rows.length ? '' : 'В Devnet пока нет записей.';
    for (const row of rows) {
      const line = document.createElement('div');
      line.className = row.err ? 'tx-error' : 'tx-success';
      for (const field of activityFields(row)) {
        const value = document.createElement('span');
        value.textContent = field;
        line.append(value);
      }
      const link = document.createElement('a');
      link.href = explorer('tx',row.signature);
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Explorer ↗';
      line.append(link);
      list.append(line);
    }
  } catch {
    if (version === historyVersion) list.textContent = 'История недоступна. Попробуйте обновить данные.';
  }
}
const forms = ['deposit','withdraw'];
const phantom = () => window.phantom?.solana;
let loadError = '', address, vault, user, busy = false, refreshing = false, epoch = 0;
const err = e => e?.code === 4001 || /user rejected/i.test(e?.message) ? 'Запрос отменён в Phantom.' : String(e?.message || e).replace(/https?:\/\/\S+/g,'[RPC URL]');
function status(message, signature) {
  $('status').textContent = message;
  $('result').scrollIntoView({block:'nearest'});
  if (signature) $('tx').href = explorer('tx',signature);
  $('tx').hidden = !signature;
}
function render() {
  $('connect').textContent = address ? 'Отключить Phantom' : 'Подключить Phantom';
  $('connect').disabled = busy;
  $('refresh').disabled = busy || refreshing;
  $('refresh').textContent = refreshing ? 'Обновляем…' : 'Обновить';
  for (const [id,value] of Object.entries(metrics(vault,user))) $(id).textContent = value;
  updateAdmin(vault,address,phantom(),refresh);
  $('user-view').textContent = address?.toBase58() ?? 'Подключите Phantom в режиме Devnet.';
  $('card').textContent = user?.card ? 'Карточка создана' : 'Создать карточку';
  $('load').textContent = loadError || (!vault ? refreshing ? 'Читаем Devnet…' : 'Vault не найден.' :
    vault.swapActive ? 'Стратегия активна. Депозит и вывод временно недоступны.' :
    vault.paused ? 'Депозиты приостановлены. Вывод доступен.' : '');
  $('card').disabled = busy || refreshing || !vault || !user || !!user.card;
  for (const kind of forms) {
    let hint = 'Введите сумму.';
    let ready = false;
    try {
      if (!address) throw Error('Подключите кошелёк для расчёта.');
      if (!vault || !user) throw Error('Нужны данные Vault и кошелька.');
      if (!user.card) throw Error('Сначала создайте карточку.');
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
  loadError = '';
  void showHistory();
  render();
  try {
    const state = await getVault();
    const walletState = state && address ? await getUser(address,state) : null;
    if (id !== epoch) return;
    vault = state;
    user = walletState;
  } catch(e) {
    if (id === epoch) {
      loadError = 'Ошибка Devnet. ' + err(e);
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
  if (!busy) status(address ? 'Кошелёк подключён.' : 'Кошелёк отключён.');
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

    }
  } catch(e) {status(err(e));}
};
phantom()?.on('accountChanged', key => {changeAccount(key).catch(e => status(err(e)));});
phantom()?.on('disconnect', () => {changeAccount(null).catch(e => status(err(e)));});
$('refresh').onclick = () => refresh().catch(e => status(err(e)));
async function submit(kind) {
  if (busy || refreshing || !address || !vault || !user) return;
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
refresh().catch(() => {});
setInterval(() => {if(!busy && !refreshing) refresh().catch(() => {});},20000);
