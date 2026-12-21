import {mountPosition} from './clmm/position.js';
import {clmmVault, readPosition, runOperation} from './clmm/transactions.js';
import {PublicKey} from '@solana/web3.js';
import {connection, vaultAddress, requireAdmin} from './client.js';

// Подключаемые модули возвращают функцию очистки обработчиков при смене роли.
const modules = {swap:null};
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

let active;
let cleanup = [];
export function updateAdmin(state, address, wallet, refresh) {
  const admin = state?.admin;
  const allowed = admin && address?.equals(admin) && wallet?.publicKey?.equals(admin);
  const el = id => document.getElementById(id);
  el('owner').textContent = admin?.toBase58() ?? '—';
  el('position').textContent = !state ? '—' : state.positionNftMint.equals(PublicKey.default)
    ? 'Нет открытой позиции' : state.positionNftMint.toBase58();
  el('role').textContent = !admin ? 'Проверяем данные Vault' : allowed
    ? 'Администратор подтверждён' : 'Только просмотр. Для операций нужен кошелёк администратора.';
  // CLMM uses its own VaultState and can be inspected without a wallet.
  connectedWallet = wallet?.publicKey && address?.equals(wallet.publicKey) ? wallet : null;
  if (!positionPanel) {
    positionPanel = mountPosition(el('clmm'), {
      connection, vaultAddress:clmmVault, refresh, readPosition, runOperation,
      getWallet:() => connectedWallet
    });
  }
  positionPanel.updateAccess();
  const identity = allowed ? admin.toBase58() : null;
  if (identity === active) return;
  active = identity;
  cleanup.forEach(dispose => dispose());
  cleanup = [];
  for (const [key, mount] of Object.entries(modules)) {
    const root = el(key);
    root.textContent = !mount ? 'Ожидает интеграции' : 'Только для администратора';
    if (!allowed || !mount) continue;
    root.replaceChildren();
    const dispose = mount(root, {connection, vaultAddress, refresh, async authorize() {
      const vault = await requireAdmin(wallet);
      return {vault, wallet};
    }});
    if (dispose) cleanup.push(dispose);
  }
}
