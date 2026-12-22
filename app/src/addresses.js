import {PublicKey} from '@solana/web3.js';
import {Buffer} from 'buffer';
import config from './config.json' with {type:'json'};
import pool from '../../config/raydium-pool.json' with {type:'json'};
import idl from './idl.json' with {type:'json'};

if (config.mint !== pool.mintA || config.program !== idl.address)
  throw Error('Проверьте Mint A и адрес программы Vault.');

export const programId = new PublicKey(config.program);
export const mint = new PublicKey(pool.mintA);
export const mintB = new PublicKey(pool.mintB);
const derive = (seed, ...keys) => PublicKey.findProgramAddressSync(
  [Buffer.from(seed), ...keys.map(key => key.toBuffer())], programId
)[0];
export const vaultAddress = derive('vault', mint);
export const accountA = derive('vault_tokens', mint);
export const shareMint = derive('share_mint', mint);
export const strategyAddress = derive('strategy', vaultAddress);
export const accountB = derive('vault_second', vaultAddress);
export const cardAddress = user => derive('user_card', vaultAddress, user);
