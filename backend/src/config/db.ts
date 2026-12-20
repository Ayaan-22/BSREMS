import mongoose from "mongoose";

type MongoFailure = Error & { code?: string | number; syscall?: string; cause?: unknown };

export class MongoStartupError extends Error {}

export function mongoStartupMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const { name, code, syscall, cause } = current as MongoFailure;
    if (name === "MongoParseError" || name === "MongoInvalidArgumentError") {
      return "MongoDB connection string is invalid. Check MONGODB_URI and URL-encode the database password.";
    }
    if (code === 18 || code === 8000) {
      return "MongoDB rejected the connection. Check the Atlas database user and rotated password.";
    }
    if (syscall?.startsWith("query") || code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") {
      return "MongoDB DNS lookup failed. Check the Atlas hostname and whether this host allows outbound DNS for MongoDB.";
    }
    if (typeof code === "string" && /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_VERIFY_|SELF_SIGNED_)/.test(code)) {
      return "MongoDB TLS negotiation failed. Check the cluster URI and the deployment's network configuration.";
    }
    current = cause;
  }
  if (error instanceof Error && /ServerSelection|MongoNetwork/.test(error.name)) {
    return "MongoDB could not be reached. Check the Atlas IP access list and the deployment's outbound network access.";
  }
  return "MongoDB connection failed. Check the Atlas connection string and deployment network access.";
}

export async function connectMongo({ managedIndexes = false } = {}) {
  const uri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/bsrems_pro";
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    bufferCommands: false,
    ...(managedIndexes ? { autoCreate: false, autoIndex: false } : {})
  });
}
