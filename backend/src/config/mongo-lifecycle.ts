import mongoose from "mongoose";
import { connectMongo } from "./db.js";
import { retry } from "../services/retry.js";

export function createMongoLifecycle(idleMs: number | undefined) {
  let leases = 0;
  let timer: NodeJS.Timeout | undefined;
  let opening: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  function release() {
    leases--;
    if (idleMs === undefined || leases > 0) return;
    timer = setTimeout(() => {
      if (leases > 0) return;
      // Closing the pool also stops the driver's topology heartbeats.
      closing = mongoose.disconnect().catch(() => {
        console.warn("Could not close the idle MongoDB connection");
      }).finally(() => { closing = undefined; });
    }, idleMs);
    timer.unref();
  }

  async function acquire() {
    clearTimeout(timer);
    leases++;
    try {
      if (closing) await closing;
      if (mongoose.connection.readyState !== 1) {
        opening ??= retry(() => connectMongo({ managedIndexes: idleMs !== undefined }))
          .finally(() => { opening = undefined; });
        await opening;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release();
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  async function withConnection<T>(work: () => Promise<T>): Promise<T> {
    const end = await acquire();
    try {
      return await work();
    } finally {
      end();
    }
  }

  async function close() {
    clearTimeout(timer);
    await (opening?.catch(() => undefined) ?? Promise.resolve());
    if (closing) await closing;
    await mongoose.disconnect();
  }

  return { acquire, withConnection, close };
}
