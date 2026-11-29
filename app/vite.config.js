import { defineConfig } from 'vite';
export default defineConfig(({command}) => {
  const rpc = process.env.SOLANA_RPC_URL;
  if (!rpc || command !== 'serve') return {};
  const target = new URL(rpc);
  if (target.protocol !== 'https:' || target.hostname !== 'devnet.helius-rpc.com') throw Error('Ожидается HTTPS Helius Devnet RPC.');
  return {
    define:{ __LOCAL_RPC__: JSON.stringify(true) },
    server:{proxy:{'/rpc':{target:target.origin,changeOrigin:true,rewrite: () => target.pathname + target.search}}},
  };
});
