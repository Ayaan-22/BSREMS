export const CHAIN_IDS = {
  hardhat: 31337,
  sepolia: 11155111
};

export const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000" : "");

export const listingChainId = import.meta.env.DEV && import.meta.env.VITE_CHAIN_ID !== String(CHAIN_IDS.sepolia)
  ? CHAIN_IDS.hardhat
  : CHAIN_IDS.sepolia;
export const listingChainName = listingChainId === CHAIN_IDS.hardhat ? "Hardhat" : "Sepolia";
