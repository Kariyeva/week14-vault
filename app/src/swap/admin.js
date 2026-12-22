import { connection } from "../client.js";
import { mountSwap, swapVault } from "./swap.js";

// This branch predates the shared dashboard. Use its existing slot when present.
function adminSlot() {
    const shared = document.getElementById("swap");
    if (shared) return shared;

    const header = document.querySelector("#app header");
    header.insertAdjacentHTML("beforeend", '<nav class="swap-nav"><a href="#dashboard">Обзор</a> · <a href="#admin">Администратор</a></nav>');
    const actions = document.querySelector("#app .actions");
    actions.insertAdjacentHTML("beforebegin", '<section id="admin"><h2>Администратор · Swap</h2><div id="swap"></div></section>');
    const admin = document.getElementById("admin");
    function route() {
        admin.hidden = location.hash !== "#admin";
        actions.style.display = admin.hidden ? "" : "none";
    }
    window.addEventListener("hashchange", route);
    route();
    return document.getElementById("swap");
}

let root;
let dispose;
let connected;

// Called after the dashboard has rendered access rights, including account changes.
export function updateSwapAdmin(address, wallet, refresh) {
    connected = wallet?.publicKey && address?.equals(wallet.publicKey) ? wallet : null;
    if (!root) {
        root = adminSlot();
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
