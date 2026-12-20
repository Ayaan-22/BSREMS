import { Router } from "express";
import { asyncHandler } from "../middleware/errors.js";
import { Property } from "../models/Property.js";
import { EventLog } from "../models/EventLog.js";
import { redis } from "../config/redis.js";

export const statsRouter = Router();

statsRouter.get("/", asyncHandler(async (_req, res) => {
  const cached = redis.isReady ? await redis.get("bsrems:stats").catch(() => null) : null;
  if (cached) {
    try { return res.json(JSON.parse(cached)); } catch { /* Read from MongoDB if the cache is stale or corrupt. */ }
  }
  const [byStatus, transactions] = await Promise.all([
    Property.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    EventLog.aggregate<{ count: number }>([{ $group: { _id: "$txHash" } }, { $count: "count" }])
  ]);
  const payload = { byStatus, transactionCount: transactions[0]?.count ?? 0, generatedAt: new Date().toISOString() };
  if (redis.isReady) {
    await redis.set("bsrems:stats", JSON.stringify(payload), { EX: 60 }).catch(() => undefined);
  }
  res.json(payload);
}));
