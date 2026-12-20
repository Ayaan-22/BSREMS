import "dotenv/config";
import compression from "compression";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import mongoose from "mongoose";
import { randomUUID } from "crypto";
import { MongoStartupError, mongoStartupMessage } from "./config/db.js";
import { createMongoLifecycle } from "./config/mongo-lifecycle.js";
import { connectRedis } from "./config/redis.js";
import { errorHandler } from "./middleware/errors.js";
import { authRouter } from "./routes/auth.js";
import { propertiesRouter } from "./routes/properties.js";
import { userRouter } from "./routes/user.js";
import { statsRouter } from "./routes/stats.js";
import { adminRouter } from "./routes/admin.js";
import { indexerOnDemand, mongoIdleTimeout, validateConfig } from "./config/env.js";
import { startIndexer } from "./services/contracts.js";

const app = express();
const onDemand = indexerOnDemand();
const database = createMongoLifecycle(onDemand ? mongoIdleTimeout() : undefined);
let requestIndexSync = () => {};
const port = Number(process.env.PORT || 5000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

app.disable("x-powered-by");
if (process.env.TRUST_PROXY_HOPS === "1") app.set("trust proxy", 1);

app.use(helmet({ crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:5173", credentials: true }));
app.use(compression());
app.get("/api/health", async (_req, res) => {
  try {
    await database.withConnection(async () => {
      const db = mongoose.connection.db;
      if (!db) throw new Error("MongoDB is unavailable");
      await db.admin().ping({ maxTimeMS: 2000 });
    });
    return res.json({ status: "ok", version: "1.0.0", indexerMode: onDemand ? "on-demand" : "continuous" });
  } catch {
    return res.status(503).json({ status: "unavailable", dependency: "mongodb" });
  }
});
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use(express.json({ limit: "128kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Request-ID", randomUUID());
  next();
});

if (onDemand) {
  app.use(["/api/properties", "/api/auth", "/api/user", "/api/stats", "/api/admin"], async (req, res, next) => {
    try {
      const release = await database.acquire();
      if (res.destroyed) {
        release();
        return;
      }
      res.once("finish", release);
      res.once("close", release);
      if (req.method === "GET" && ["/api/properties", "/api/user", "/api/stats", "/api/admin"].includes(req.baseUrl)) {
        requestIndexSync();
      }
      next();
    } catch {
      res.status(503).json({ error: "Database unavailable. Try again shortly." });
    }
  });
}

app.use("/api/auth", authRouter);
app.use("/api/properties", propertiesRouter);
app.use("/api/user", userRouter);
app.use("/api/stats", statsRouter);
app.use("/api/admin", adminRouter);
app.use(errorHandler);

async function bootstrap() {
  validateConfig();
  try {
    await database.withConnection(async () => {
      if (onDemand) {
        // Establish schema indexes once with a live lease. Idle reconnects
        // must not schedule more index or collection initialization.
        await Promise.all(Object.values(mongoose.models).map((model) => model.createIndexes()));
      }
    });
  } catch (error) {
    throw new MongoStartupError(mongoStartupMessage(error));
  }
  if (!onDemand) void connectRedis().catch(() => undefined);
  const indexer = startIndexer({ onDemand, withDatabase: database.withConnection });
  requestIndexSync = indexer.requestSync;
  const server = app.listen(port, "0.0.0.0", () => {
    console.info(`BSREMS Pro API listening on ${port}`);
    console.info(`Registry indexing mode: ${onDemand ? "on-demand" : "continuous"}`);
  });
  const shutdown = () => {
    requestIndexSync = () => {};
    const deadline = setTimeout(() => process.exit(1), 9000);
    deadline.unref();
    const indexingStopped = indexer.stop();
    server.close(() => { void indexingStopped.then(database.close).finally(() => process.exit(0)); });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

bootstrap().catch((error) => {
  const configurationFailure = error instanceof Error && /^(Set JWT_SECRET|Set PIN_UPLOAD_WALLETS|Invalid PIN_UPLOAD_WALLETS|Missing required configuration|FRONTEND_URL|Invalid MONGODB_URI|Invalid PROPERTY_REGISTRY_ADDRESS|Invalid INDEXER_)/.test(error.message);
  console.error("API startup failed:", configurationFailure || error instanceof MongoStartupError
    ? error.message : error instanceof Error ? error.name : "Unknown error");
  process.exit(1);
});

export default app;
