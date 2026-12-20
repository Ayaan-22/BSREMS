import { useMutation } from "@tanstack/react-query";
import { useAccount, useSignMessage } from "wagmi";
import { API_URL } from "../lib/constants";

export async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const signals = [AbortSignal.timeout(45000)];
  if (options.signal) signals.push(options.signal);
  const response = await fetch(API_URL + path, { ...options, signal: AbortSignal.any(signals) });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body?.error === "string" ? body.error : "Service temporarily unavailable";
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (body === null) throw new Error("Unexpected service response");
  return body as T;
}

export function useIPFS() {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();

  async function authorize() {
    if (!address) throw new Error("Connect your wallet first");
    const { message, nonce } = await requestJson<{ message: string; nonce: string }>(
      "/api/auth/nonce/" + address,
      { cache: "no-store" }
    );
    const signature = await signMessageAsync({ account: address, message });
    const { token } = await requestJson<{ token: string }>("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, signature, nonce })
    });
    return token;
  }

  const uploadFile = useMutation({
    retry: false,
    mutationFn: async ({ file, token }: { file: File; token: string }) => {
      const body = new FormData();
      body.append("file", file);
      return requestJson<{ cid: string; uri: string }>("/api/properties/ipfs/upload", {
        method: "POST", headers: { Authorization: "Bearer " + token }, body
      });
    }
  });

  const pinMetadata = useMutation({
    retry: false,
    mutationFn: async ({ metadata, token }: { metadata: unknown; token: string }) => {
      return requestJson<{ cid: string; uri: string }>("/api/properties/metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(metadata)
      });
    }
  });

  return { authorize, uploadFile, pinMetadata };
}
