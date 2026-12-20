import { Link, useNavigate } from "react-router-dom";
import { useReadContract } from "wagmi";
import { formatEther, parseEventLogs, zeroAddress } from "viem";
import { eqAddress, useFlowTransaction } from "../../hooks/useFlowTransaction";
import { contracts } from "../../lib/contracts";
import { listingChainId } from "../../lib/constants";
import { flowAbi } from "../../lib/flows";
import { Button } from "../ui/Button";
import { TransactionFeedback } from "../common/FlowControls";

export function StartEscrow({ propertyId }: { propertyId: bigint }) {
  const navigate = useNavigate();
  const target = contracts.escrowManager;
  const tx = useFlowTransaction(target, (receipt) => {
    const [created] = parseEventLogs({ abi: flowAbi, eventName: "EscrowCreated", logs: receipt.logs.filter((log) => eqAddress(log.address, target)) });
    if (created?.args.escrowId) navigate("/escrow/" + created.args.escrowId);
  });
  const call = { address: contracts.propertyRegistry, abi: flowAbi, chainId: listingChainId, args: [propertyId] as const };
  const owner = useReadContract({ ...call, functionName: "ownerOfProperty", query: { enabled: Boolean(call.address), refetchInterval: 12000 } });
  const price = useReadContract({ ...call, functionName: "priceOf", query: { enabled: Boolean(call.address), refetchInterval: 12000 } });
  const status = useReadContract({ ...call, functionName: "statusOf", query: { enabled: Boolean(call.address), refetchInterval: 12000 } });
  const current = useReadContract({ ...call, address: target, functionName: "propertyEscrow", query: { enabled: Boolean(target), refetchInterval: 12000 } });
  const paymentAllowed = owner.data && owner.data !== zeroAddress && price.data && status.data === 0 && !eqAddress(owner.data, tx.address);

  return (
    <div className="space-y-3">
      {current.data ? <Link className="text-accent-soft underline" to={"/escrow/" + current.data}>Open escrow #{current.data.toString()}</Link> : (
        <Button className="w-full" disabled={!paymentAllowed || Boolean(tx.disabledReason) || tx.busy} onClick={() => {
          if (paymentAllowed && owner.data && price.data) tx.send("createEscrow", [propertyId, owner.data, 0n], price.data);
        }}>{price.data ? "Fund escrow · " + formatEther(price.data) + " ETH" : "Fund escrow"}</Button>
      )}
      {eqAddress(owner.data, tx.address) && !current.data && <p className="text-sm text-muted">A buyer funds escrow from this listing.</p>}
      {(owner.isError || price.isError || status.isError || current.isError) && <p role="alert">Contract state is unavailable.</p>}
      <TransactionFeedback tx={tx} />
    </div>
  );
}
