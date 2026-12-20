import { ethers } from "ethers";

export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32 || secret === "dev-secret-change-me") {
    throw new Error("Set JWT_SECRET to a random secret of at least 32 bytes");
  }
  return secret;
}

export function uploadWallets() {
  return (process.env.PIN_UPLOAD_WALLETS ?? "").split(",").map((wallet) => wallet.trim().toLowerCase()).filter(Boolean);
}

export function indexerOnDemand() {
  const mode = process.env.INDEXER_MODE;
  if (mode !== undefined && mode !== "on-demand" && mode !== "continuous") {
    throw new Error("Invalid INDEXER_MODE: use on-demand or continuous");
  }
  return mode === undefined ? Boolean(process.env.RAILWAY_ENVIRONMENT_ID) : mode === "on-demand";
}

export function mongoIdleTimeout() {
  const value = Number(process.env.MONGO_IDLE_MS ?? 30000);
  if (!Number.isSafeInteger(value) || value < 1000 || value > 300000) {
    throw new Error("Invalid MONGO_IDLE_MS: use an integer from 1000 to 300000");
  }
  return value;
}

export function validateConfig() {
  jwtSecret();
  const production = process.env.NODE_ENV === "production";
  if (production) {
    for (const key of ["MONGODB_URI", "FRONTEND_URL", "SEPOLIA_RPC_URL", "PROPERTY_REGISTRY_ADDRESS", "INDEXER_START_BLOCK"]) {
      if (!process.env[key]) throw new Error("Missing required configuration: " + key);
    }
    const uri = process.env.MONGODB_URI!;
    if (!/^mongodb(?:\+srv)?:\/\//.test(uri) || /\s/.test(uri)) {
      throw new Error("Invalid MONGODB_URI. Paste the MongoDB connection string on one line and URL-encode the password.");
    }
    const frontendUrl = process.env.FRONTEND_URL!;
    const origin = URL.canParse(frontendUrl) ? new URL(frontendUrl) : undefined;
    if (origin?.protocol !== "https:" || origin.origin !== frontendUrl) {
      throw new Error("FRONTEND_URL must be a single HTTPS origin");
    }
  }
  const wallets = uploadWallets();
  if (wallets.some((wallet) => !ethers.isAddress(wallet) || wallet === ethers.ZeroAddress)) {
    throw new Error("Invalid PIN_UPLOAD_WALLETS");
  }
  if (production && process.env.PINATA_JWT && wallets.length === 0) {
    throw new Error("Set PIN_UPLOAD_WALLETS when Pinata is enabled");
  }
  const registry = process.env.PROPERTY_REGISTRY_ADDRESS;
  if (registry && (!ethers.isAddress(registry) || registry === ethers.ZeroAddress)) {
    throw new Error("Invalid PROPERTY_REGISTRY_ADDRESS");
  }
  for (const key of ["INDEXER_START_BLOCK", "INDEXER_CONFIRMATIONS", "INDEXER_CHAIN_ID"]) {
    const value = process.env[key];
    if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) {
      throw new Error("Invalid " + key);
    }
  }
}
