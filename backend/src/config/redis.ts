import { createClient } from "redis";

export const redis = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  socket: { connectTimeout: 2000, reconnectStrategy: (attempt) => Math.min(500 * 2 ** Math.min(attempt, 6), 30000) },
  disableOfflineQueue: true
});

let lastWarning = 0;
redis.on("error", (error: Error) => {
  if (Date.now() - lastWarning < 60000) return;
  lastWarning = Date.now();
  console.warn("Redis cache unavailable:", error.name);
});

export async function connectRedis() {
  if (process.env.NODE_ENV === "production" && !process.env.REDIS_URL) return;
  if (!redis.isOpen) await redis.connect();
}
