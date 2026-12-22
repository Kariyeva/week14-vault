import {mountPosition} from './clmm/position.js';
import {clmmVault, readPosition, runOperation} from './clmm/transactions.js';
import {PublicKey} from '@solana/web3.js';
import {connection} from './client.js';
import {updateSwapAdmin, refreshSwap} from './swap/admin.js';

let positionPanel;
let connectedWallet;
const slots = {
  swap:['Swap','Обмен токенов через Raydium'],
  clmm:['Позиция CLMM','Ценовой диапазон · Открытие · Закрытие · Сбор комиссий']
};
export const adminPanel = `
  <section><h2>Права доступа · демо-Vault</h2><p id="role"></p>
  <p>Администратор <span id="owner"></span></p>
  <p>NFT позиции <span id="position"></span></p></section>
  <div class="pair">${Object.entries(slots).map(([key,[title,description]]) =>
    `<section><h2>${title}</h2><p>${description}</p><div id="${key}"></div></section>`
  ).join('')}</div>`;

export function updateAdmin(state, address, wallet, refresh) {
  const admin = state?.admin;
  const allowed = admin && address?.equals(admin) && wallet?.publicKey?.equals(admin);
  const el = id => document.getElementById(id);
  el('owner').textContent = admin?.toBase58() ?? '—';
  el('position').textContent = !state ? '—' : state.positionNftMint.equals(PublicKey.default)
    ? 'Нет открытой позиции' : state.positionNftMint.toBase58();
  el('role').textContent = !admin ? 'Проверяем данные Vault' : allowed
    ? 'Администратор подтверждён' : 'Только просмотр. Для операций нужен кошелёк администратора.';
  // Both strategy panels use Mint A, independently of the Mint B demo role.
  connectedWallet = wallet?.publicKey && address?.equals(wallet.publicKey) ? wallet : null;
  if (!positionPanel) {
    positionPanel = mountPosition(el('clmm'), {
      connection, vaultAddress:clmmVault, readPosition, runOperation,
      refresh:slot => Promise.all([refreshSwap(slot), refresh()]),
      getWallet:() => connectedWallet
    });
  }
  positionPanel.updateAccess();
  updateSwapAdmin(address, wallet, slot => Promise.all([positionPanel.reload(slot), refresh()]));
}
