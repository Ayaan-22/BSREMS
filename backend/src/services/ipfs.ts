import { createHash } from "node:crypto";
import { basename } from "node:path";

async function pin(body: FormData) {
  const token = process.env.PINATA_JWT;
  try {
    const response = await fetch("https://uploads.pinata.cloud/v3/files", {
      method: "POST", headers: { Authorization: "Bearer " + token },
      body, signal: AbortSignal.timeout(20_000), redirect: "error"
    });
    if (!response.ok) throw new Error("Pinata request rejected");
    const result = await response.json() as { data?: { cid?: string } };
    if (!result.data?.cid || !/^[a-zA-Z0-9]{20,120}$/.test(result.data.cid)) throw new Error("Invalid Pinata response");
    return { cid: result.data.cid };
  } catch {
    throw Object.assign(new Error("Storage unavailable"), { status: 503 });
  }
}

function fileBody(file: Blob, name: string) {
  const body = new FormData();
  body.set("network", "public");
  body.set("file", file, name);
  return body;
}

function placeholder(bytes: Buffer) {
  if (process.env.NODE_ENV === "production") {
    throw Object.assign(new Error("Storage unavailable"), { status: 503 });
  }
  return { cid: "dev-" + createHash("sha256").update(bytes).digest("hex") };
}

export async function pinJson(metadata: unknown) {
  const json = JSON.stringify(metadata);
  if (!process.env.PINATA_JWT) return placeholder(Buffer.from(json));
  return pin(fileBody(new Blob([json], { type: "application/json" }), "metadata.json"));
}

export async function pinFile(buffer: Buffer, filename: string) {
  if (!process.env.PINATA_JWT) return placeholder(buffer);
  return pin(fileBody(new Blob([new Uint8Array(buffer)]), basename(filename)));
}
