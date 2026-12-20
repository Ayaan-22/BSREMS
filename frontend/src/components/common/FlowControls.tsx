import { useState } from "react";
import { useReadContract } from "wagmi";
import { formatEther } from "viem";
import { listingChainId } from "../../lib/constants";
import { flowAbi } from "../../lib/flows";
import { readyAddress, type FlowTransaction } from "../../hooks/useFlowTransaction";
import { Button } from "../ui/Button";

export function TransactionFeedback({ tx }: { tx: FlowTransaction }) {
  return (
    <div className="space-y-1 break-all text-sm text-muted">
      {tx.disabledReason && <p>{tx.disabledReason}</p>}
      {tx.status && <p role="status">{tx.status}</p>}
      {tx.hash && <p className="font-mono text-xs">{tx.hash}</p>}
      {tx.error && <p role="alert" className="text-red-300">{tx.error}</p>}
    </div>
  );
}

export function Withdrawal({ target, tx }: { target?: `0x${string}`; tx: FlowTransaction }) {
  const [recipient, setRecipient] = useState("");
  const credit = useReadContract({
    address: target, chainId: listingChainId, abi: flowAbi, functionName: "withdrawable",
    args: tx.address ? [tx.address] : undefined,
    query: { enabled: Boolean(target && tx.address), refetchInterval: 12000 }
  });
  if (!credit.data) return null;
  const destination = recipient.trim() || tx.address;
  return (
    <form className="grid gap-3 rounded-xl border border-white/10 p-4" onSubmit={(event) => {
      event.preventDefault();
      if (readyAddress(destination)) tx.send("withdrawTo", [destination]);
    }}>
      <p>Available to withdraw: {formatEther(credit.data)} ETH</p>
      <label className="grid gap-1 text-sm">Recipient wallet
        <input className="field" value={recipient} onChange={(event) => setRecipient(event.target.value)} placeholder={tx.address} />
      </label>
      <Button type="submit" disabled={Boolean(tx.disabledReason) || tx.busy || !readyAddress(destination)}>Withdraw</Button>
    </form>
  );
}
