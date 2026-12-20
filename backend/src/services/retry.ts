import { setTimeout as delay } from "node:timers/promises";

export async function retry<T>(operation: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await delay(Math.min(500 * 2 ** (attempt - 1), 5000) + Math.random() * 250);
    }
  }
}
