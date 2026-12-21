import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey, VersionedTransaction, TransactionMessage } from "@solana/web3.js";
import BN from "bn.js";
import idl from "../idl.json" with {type:"json"};
import {
    assertFresh, getMinimumOut, parseAmount, readPool, readSwapState, requireSwapAdmin,
    signSwap, swapVault, validateInput
} from "./swap.js";

const admin = Keypair.generate();
const wallet = { isPhantom:true, publicKey:admin.publicKey };
const vault = { admin:admin.publicKey, positionNftMint:PublicKey.default, paused:false };

test("Swap uses the Mint A strategy Vault and rejects the deposit demo and non-Devnet RPC", async () => {
    assert.equal(swapVault.toBase58(),"4AWPqCSaV8h4J1pVL9AtSCrL86c1VVGFfYXUrAYAuZg9");
    await assert.rejects(readSwapState({},new PublicKey("C8BDxmPit2BvxedD5uQXmRtDkmfb8kaV6intLP7H6XYM")),/Mint A/);
    await assert.rejects(readPool({getGenesisHash:async () => "other"}), /Devnet/);
});

test("A to B uses half the available balance rounded down, B to A can use the entire balance", () => {
    const balances = [11n,7n];
    validateInput("a-to-b",5n,balances);
    assert.throws(() => validateInput("a-to-b",6n,balances),/50%/);
    validateInput("b-to-a",7n,balances);
    assert.throws(() => validateInput("b-to-a",8n,balances),/баланс/);
    assert.throws(() => validateInput("invalid",1n,balances),/направление/);
});

test("amounts and slippage stay within the program's u64 and positive minimum bounds", () => {
    assert.equal(parseAmount("1,000001",6),1000001n);
    assert.equal(parseAmount("18446744073709.551615",6),2n**64n-1n);
    assert.throws(() => parseAmount("18446744073709.551616",6));
    assert.equal(getMinimumOut(100n,0n),100n);
    assert.throws(() => getMinimumOut(1n,1n));
    assert.throws(() => getMinimumOut(100n,-1n));
    assert.throws(() => getMinimumOut(100n,10000n));
});

test("IDL encodes both swap directions and requires the Vault administrator", async () => {
    const program = new Program(idl,{connection:{}});
    const keys = ["vaultState","swapStrategy","vaultTokenAccount","secondTokenAccount","poolState",
        "ammConfig","poolVaultA","poolVaultB","observationState","tickArray","admin","clmmProgram","tokenProgram"];
    const accounts = Object.fromEntries(keys.map(name => [name,Keypair.generate().publicKey]));
    for (const forward of [true,false]) {
        const ix = await program.methods.swapTokens(new BN(5000000),new BN(4900618),forward)
            .accountsStrict(accounts).instruction();
        assert.deepEqual(ix.keys.map(k => k.pubkey),Object.values(accounts));
        assert.deepEqual(ix.keys.filter(k => k.isSigner).map(k => k.pubkey),[accounts.admin]);
        assert.deepEqual(ix.data.subarray(0,8),createHash("sha256").update("global:swap_tokens").digest().subarray(0,8));
        assert.equal(ix.data.readBigUInt64LE(8),5000000n);
        assert.equal(ix.data.readBigUInt64LE(16),4900618n);
        assert.equal(ix.data[24],Number(forward));
    }
});

test("signing is blocked on pause, open position, wrong wallet or expired quote", () => {
    requireSwapAdmin(wallet,vault);
    assert.throws(() => requireSwapAdmin(null,vault),/Phantom/);
    assert.throws(() => requireSwapAdmin({...wallet,publicKey:swapVault},vault),/администратора/);
    assert.throws(() => requireSwapAdmin(wallet,{...vault,paused:true}),/паузе/);
    assert.throws(() => requireSwapAdmin(wallet,{...vault,positionNftMint:swapVault}),/CLMM/);
    assert.throws(() => assertFresh({createdAt:Date.now()-60001}),/устарел/);
});

test("a cancelled request or account change cannot produce a sendable transaction", async () => {
    const tx = new VersionedTransaction(new TransactionMessage({
        payerKey:admin.publicKey,recentBlockhash:PublicKey.default.toBase58(),instructions:[]
    }).compileToV0Message());
    const quote = {createdAt:Date.now()};
    let provider = {...wallet, async signTransaction() { throw {code:4001}; }};
    const authorize = () => ({wallet:provider});
    await assert.rejects(signSwap(tx,quote,vault,authorize),{code:4001});
    provider = {...wallet, async signTransaction(tx) {
        tx.sign([admin]);
        provider = null;
        return tx;
    }};
    await assert.rejects(signSwap(tx,quote,vault,authorize),/Phantom/);
});
