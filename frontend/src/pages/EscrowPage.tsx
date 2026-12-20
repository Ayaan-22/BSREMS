import { useParams } from "react-router-dom";
import { useReadContract } from "wagmi";
import { formatEther, keccak256, toHex, zeroAddress } from "viem";
import { agreementId, eqAddress, useFlowTransaction } from "../hooks/useFlowTransaction";
import { contracts } from "../lib/contracts";
import { listingChainId } from "../lib/constants";
import { flowAbi } from "../lib/flows";
import { PageHeader } from "../components/layout/PageWrapper";
import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { AddressBadge } from "../components/common/AddressBadge";
import { TransactionFeedback, Withdrawal } from "../components/common/FlowControls";
import { AgreementLookup, WalletAgreements } from "../components/common/AgreementLookup";

const statuses = ["Awaiting funding", "Funded", "Completed", "Disputed", "Refund credited", "Cancelled"];
const grace = 30n * 86400n;

export function EscrowPage() {
  const { id: rawId } = useParams();
  const id = agreementId(rawId);
  const target = contracts.escrowManager;
  const tx = useFlowTransaction(target);
  const args = id ? [id] as const : undefined;
  const config = { address: target, abi: flowAbi, chainId: listingChainId };
  const options = { enabled: Boolean(id && target), refetchInterval: 12000 };
  const record = useReadContract({ ...config, functionName: "escrows", args, query: options });
  const quote = useReadContract({ ...config, functionName: "quotedPrice", args, query: options });
  const arbiter = useReadContract({ ...config, functionName: "hasRole",
    args: tx.address ? [keccak256(toHex("ARBITER_ROLE")), tx.address] : undefined,
    query: { enabled: Boolean(target && tx.address), refetchInterval: 12000 }
  });
  const paused = useReadContract({ ...config, functionName: "paused", query: { enabled: Boolean(target), refetchInterval: 12000 } });
  const [property, buyer, seller, amount, status, , deadline, buyerApproved, sellerApproved] = record.data ?? [];
  const deed = useReadContract({ ...config, address: contracts.propertyToken, functionName: "propertyToToken",
    args: property ? [property] : undefined,
    query: { enabled: Boolean(contracts.propertyToken && property && status === 2), refetchInterval: 12000 }
  });
  const isBuyer = eqAddress(buyer, tx.address);
  const isSeller = eqAddress(seller, tx.address);
  const participant = isBuyer || isSeller;
  const now = BigInt(Math.floor(Date.now() / 1000));
  const expired = deadline !== undefined && now >= deadline;
  const disputeExpired = deadline !== undefined && now >= deadline + grace;
  const disabled = tx.busy || Boolean(tx.disabledReason);
  const active = record.data && buyer !== zeroAddress && property !== undefined;

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Settlement" title={id ? "Escrow #" + id : "Escrow"} description="Review a deal and manage your on-chain payments." />
      <Card className="space-y-5">
        <AgreementLookup kind="escrow" />
        <WalletAgreements kind="escrow" />
        {rawId && !id && <p role="alert">Enter a valid escrow ID.</p>}
        {id !== undefined && !target && <p>Escrow contract is unavailable.</p>}
        {id !== undefined && target && record.isPending && <p role="status">Loading escrow…</p>}
        {record.isError && <p role="alert">Could not read this escrow from the configured network.</p>}
        {record.data && !active && <p>Escrow not found.</p>}
        {id !== undefined && active && <>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt>Status</dt><dd>{statuses[status ?? 0]}</dd></div>
            <div><dt>Property</dt><dd>#{property.toString()}</dd></div>
            <div><dt>Buyer</dt><dd><AddressBadge address={buyer} /> {buyerApproved ? "Approved" : "Awaiting approval"}</dd></div>
            <div><dt>Seller</dt><dd><AddressBadge address={seller} /> {sellerApproved ? "Approved" : "Awaiting approval"}</dd></div>
            <div><dt>Purchase price</dt><dd>{formatEther(quote.data ?? amount ?? 0n)} ETH</dd></div>
            {Boolean(deed.data) && <div><dt>Deed receipt</dt><dd>#{deed.data?.toString()}</dd></div>}
            <div><dt>Deadline</dt><dd>{new Date(Number(deadline ?? 0n) * 1000).toLocaleString()}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            {status === 0 && isBuyer && !expired && Boolean(quote.data) && <Button disabled={disabled || paused.data !== false} onClick={() => tx.send("depositFunds", [id], quote.data)}>Fund escrow</Button>}
            {status === 1 && participant && !expired && !(isBuyer ? buyerApproved : sellerApproved) &&
              <Button disabled={disabled || paused.data !== false} onClick={() => tx.send("approveDeal", [id])}>Approve sale</Button>}
            {status === 1 && participant && !expired &&
              <Button variant="danger" disabled={disabled || paused.data !== false} onClick={() => tx.send("raiseDispute", [id])}>Raise dispute</Button>}
            {participant && (status === 0 || (status === 1 && expired) || (status === 3 && disputeExpired)) &&
              <Button variant="secondary" disabled={disabled} onClick={() => tx.send("cancelEscrow", [id])}>{status === 0 ? "Cancel escrow" : "Credit buyer refund"}</Button>}
            {status === 3 && arbiter.data && !disputeExpired && <>
              <Button disabled={disabled || paused.data !== false} onClick={() => tx.send("resolveDispute", [id, true])}>Settle for seller</Button>
              <Button variant="secondary" disabled={disabled || paused.data !== false} onClick={() => tx.send("resolveDispute", [id, false])}>Refund buyer</Button>
            </>}
          </div>
          {paused.data && <p className="text-sm text-muted">Escrow is paused. Eligible refunds and withdrawals remain available.</p>}
        </>}
        <Withdrawal target={target} tx={tx} />
        <TransactionFeedback tx={tx} />
      </Card>
    </div>
  );
}
