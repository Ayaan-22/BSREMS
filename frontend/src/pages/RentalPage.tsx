import { useParams } from "react-router-dom";
import { useReadContract } from "wagmi";
import { formatEther, keccak256, toHex, zeroAddress } from "viem";
import { contracts } from "../lib/contracts";
import { listingChainId } from "../lib/constants";
import { flowAbi } from "../lib/flows";
import { agreementId, eqAddress, useFlowTransaction } from "../hooks/useFlowTransaction";
import { AgreementLookup, WalletAgreements } from "../components/common/AgreementLookup";
import { AddressBadge } from "../components/common/AddressBadge";
import { TransactionFeedback, Withdrawal } from "../components/common/FlowControls";
import { PageHeader } from "../components/layout/PageWrapper";
import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";

const statuses = ["Active", "Completed", "Terminated", "Disputed"];
const period = 30n * 86400n;

export function RentalPage() {
  const { id: rawId } = useParams();
  const id = agreementId(rawId);
  const target = contracts.rentalAgreement;
  const tx = useFlowTransaction(target);
  const args = id ? [id] as const : undefined;
  const config = { address: target, abi: flowAbi, chainId: listingChainId };
  const opts = { enabled: Boolean(id && target), refetchInterval: 12000 };
  const record = useReadContract({ ...config, functionName: "rentals", args, query: opts });
  const history = useReadContract({ ...config, functionName: "getRentPaymentHistory", args,
    query: { ...opts, enabled: Boolean(id && target && record.data && record.data[1] !== zeroAddress) } });
  const dispute = useReadContract({ ...config, functionName: "disputeStartedAt", args, query: opts });
  const paused = useReadContract({ ...config, functionName: "paused", query: { enabled: Boolean(target), refetchInterval: 12000 } });
  const arbiter = useReadContract({ ...config, functionName: "hasRole",
    args: tx.address ? [keccak256(toHex("ARBITER_ROLE")), tx.address] : undefined,
    query: { enabled: Boolean(target && tx.address), refetchInterval: 12000 }
  });
  const [property, tenant, landlord, rent, deposit, start, end, status] = record.data ?? [];
  const isTenant = eqAddress(tenant, tx.address);
  const participant = isTenant || eqAddress(landlord, tx.address);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const canPay = status === 0 && start !== undefined && end !== undefined && history.data &&
    now >= start && now < end && BigInt(history.data.length) <= (now - start) / period;
  const disputeExpired = Boolean(dispute.data && now >= dispute.data + period);
  const disabled = tx.busy || Boolean(tx.disabledReason);
  const found = record.data && tenant !== zeroAddress && property !== undefined;

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Rental agreements" title={id ? "Rental #" + id : "Rentals"} description="Manage rent, deposits, and disputes for an accepted rental." />
      <Card className="space-y-5">
        <AgreementLookup kind="rental" />
        <WalletAgreements kind="rental" />
        {rawId && !id && <p role="alert">Enter a valid rental ID.</p>}
        {id !== undefined && !target && <p>Rental contract is unavailable.</p>}
        {id !== undefined && target && record.isPending && <p role="status">Loading rental…</p>}
        {record.isError && <p role="alert">Could not read this rental from the configured network.</p>}
        {record.data && !found && <p>Rental not found.</p>}
        {id !== undefined && found && <>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt>Status</dt><dd>{statuses[status ?? 0]}</dd></div>
            <div><dt>Property</dt><dd>#{property.toString()}</dd></div>
            <div><dt>Tenant</dt><dd><AddressBadge address={tenant} /></dd></div>
            <div><dt>Landlord</dt><dd><AddressBadge address={landlord} /></dd></div>
            <div><dt>Rent per 30 days</dt><dd>{formatEther(rent ?? 0n)} ETH</dd></div>
            <div><dt>Held deposit</dt><dd>{formatEther(deposit ?? 0n)} ETH</dd></div>
            <div><dt>Start</dt><dd>{new Date(Number(start ?? 0n) * 1000).toLocaleString()}</dd></div>
            <div><dt>End</dt><dd>{new Date(Number(end ?? 0n) * 1000).toLocaleString()}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            {isTenant && canPay && <Button disabled={disabled || paused.data !== false} onClick={() => tx.send("payRent", [id], rent)}>Pay rent</Button>}
            {participant && status === 0 && <Button variant="secondary" disabled={disabled} onClick={() => tx.send("terminateRental", [id])}>{end !== undefined && now >= end ? "Complete rental" : "End rental early"}</Button>}
            {participant && status === 0 && <Button variant="danger" disabled={disabled || paused.data !== false} onClick={() => tx.send("raiseDispute", [id])}>Raise dispute</Button>}
            {participant && status === 3 && disputeExpired && <Button variant="secondary" disabled={disabled} onClick={() => tx.send("terminateRental", [id])}>Close expired dispute</Button>}
            {(participant || arbiter.data) && (status === 1 || status === 2) && Boolean(deposit) &&
              <Button disabled={disabled} onClick={() => tx.send("releaseDeposit", [id])}>Credit deposit payout</Button>}
            {arbiter.data && status === 3 && !disputeExpired && <>
              <Button disabled={disabled || paused.data !== false} onClick={() => tx.send("resolveDispute", [id, false])}>Resume or complete rental</Button>
              <Button variant="secondary" disabled={disabled || paused.data !== false} onClick={() => tx.send("resolveDispute", [id, true])}>Close rental and return deposit</Button>
            </>}
          </div>
          {isTenant && status === 0 && end !== undefined && now < end && <p className="text-sm text-muted">Ending early credits 25% of the deposit to the landlord.</p>}
          {paused.data && <p className="text-sm text-muted">Rental payments and arbitration are paused. Eligible exits and withdrawals remain available.</p>}
          <section>
            <h2 className="font-semibold">Rent payments</h2>
            {history.isError ? <p role="alert">Could not load payment history.</p>
              : history.isPending ? <p role="status">Loading payments…</p>
              : history.data?.length ? <ul className="mt-2 space-y-2">{history.data.map((payment, index) =>
                <li key={index}>{formatEther(payment.amount)} ETH · {new Date(Number(payment.paidAt) * 1000).toLocaleString()}</li>
              )}</ul> : <p className="text-sm text-muted">No rent payments recorded.</p>}
          </section>
        </>}
        <Withdrawal target={target} tx={tx} />
        <TransactionFeedback tx={tx} />
      </Card>
    </div>
  );
}
