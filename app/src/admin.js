import {mountPosition} from './clmm/position.js';
import {clmmVault, readPosition, runOperation, prepare} from './clmm/transactions.js';
import {PublicKey} from '@solana/web3.js';
import {connection} from './client.js';
import {updateSwapAdmin, refreshSwap} from './swap/admin.js';
import {mountSmartAssistant} from './clmm/assistant.js';

let positionPanel;
let smartAssistant;
let connectedWallet;
const slots = {
  swap:['Swap','Обмен токенов через Raydium'],
  clmm:['Позиция CLMM','Ценовой диапазон · Открытие · Закрытие · Сбор комиссий']
};
export const adminPanel = `
  <section><h2>Права доступа · Vault Mint A</h2><p id="role"></p>
  <p>Администратор <span id="owner"></span></p>
  <p>NFT позиции <span id="position"></span></p></section>
  <div class="pair">${Object.entries(slots).map(([key,[title,description]]) =>
    `<section><h2>${title}</h2><p>${description}</p><div id="${key}"></div></section>`
  ).join('')}</div>
  <section class="smart-assistant-card"><h2>Smart Rebalance Assistant</h2>
  <p>Анализ текущей CLMM-позиции из Solana Devnet</p><div id="smart-rebalance"></div></section>`;

export function updateAdmin(state, address, wallet, refresh) {
  const admin = state?.admin;
  const allowed = admin && address?.equals(admin) && wallet?.publicKey?.equals(admin);
  const el = id => document.getElementById(id);
  el('owner').textContent = admin?.toBase58() ?? '—';
  el('position').textContent = !state ? '—' : state.positionNftMint.equals(PublicKey.default)
    ? 'Нет открытой позиции' : state.positionNftMint.toBase58();
  el('role').textContent = !admin ? 'Проверяем данные Vault' : allowed
    ? 'Администратор подтверждён' : 'Только просмотр. Для операций нужен кошелёк администратора.';
  connectedWallet = wallet?.publicKey && address?.equals(wallet.publicKey) ? wallet : null;
  if (!positionPanel) {
    positionPanel = mountPosition(el('clmm'), {
      connection, vaultAddress:clmmVault, readPosition, runOperation,
      simulateRebalance:prepare,
      refresh:slot => Promise.all([refreshSwap(slot), refresh(slot)]),
      onState:state => smartAssistant?.update(state),
      getWallet:() => connectedWallet
    });
    smartAssistant = mountSmartAssistant(el('smart-rebalance'), positionPanel);
    smartAssistant.update(positionPanel.getState());
  }
  positionPanel.updateAccess();
  updateSwapAdmin(address, wallet, slot => Promise.all([positionPanel.reload(slot), refresh(slot)]));
}
