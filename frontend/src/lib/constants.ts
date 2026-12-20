export const CHAIN_IDS = {
  hardhat: 31337,
  sepolia: 11155111
};

export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5000";

export const listingChainId = Number(import.meta.env.VITE_CHAIN_ID || CHAIN_IDS.hardhat);
