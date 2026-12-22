import { connection } from "../client.js";
import { mountSwap, swapVault } from "./swap.js";

let root;
let dispose;
let connected;

// Called after the dashboard has rendered access rights, including account changes.
export function updateSwapAdmin(address, wallet, refresh) {
    connected = wallet?.publicKey && address?.equals(wallet.publicKey) ? wallet : null;
    if (!root) {
        root = document.getElementById("swap");
        window.addEventListener("hashchange", () => updatePanel(refresh));
    }
    updatePanel(refresh);
}

function updatePanel(refresh) {
    if (location.hash !== "#admin") return;
    if (!root.querySelector(".swap-module")) {
        dispose?.();
        dispose = mountSwap(root, {
            connection,
            vaultAddress:swapVault,
            authorize() {
                if (location.hash !== "#admin" || !connected?.publicKey)
                    throw new Error("Подключите Phantom администратора Swap Vault");
                return { wallet:connected };
            },
            refresh
        });
    }
    dispose.updateAccess(connected);
}

// A confirmed CLMM action changes the same balances and may change Swap access.
export function refreshSwap(slot) {
    return dispose?.reload(slot);
}
