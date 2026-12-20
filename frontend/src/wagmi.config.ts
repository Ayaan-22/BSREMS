import { http, createConfig } from "wagmi";
import { hardhat, sepolia } from "wagmi/chains";
import { injected, walletConnect } from "wagmi/connectors";
import { CHAIN_IDS, listingChainId } from "./lib/constants";

const walletConnectProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
const connectors = [
  injected(),
  ...(walletConnectProjectId ? [walletConnect({ projectId: walletConnectProjectId })] : [])
];

export const wagmiConfig = import.meta.env.DEV && listingChainId === CHAIN_IDS.hardhat
  ? createConfig({ chains: [hardhat], connectors, transports: { [hardhat.id]: http("http://127.0.0.1:8545") } })
  : createConfig({ chains: [sepolia], connectors, transports: { [sepolia.id]: http(import.meta.env.VITE_SEPOLIA_RPC_URL) } });
