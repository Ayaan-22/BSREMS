import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useReadContract } from "wagmi";
import { formatEther, parseEther, parseEventLogs } from "viem";
import { eqAddress, readyAddress, useFlowTransaction } from "../../hooks/useFlowTransaction";
import { contracts } from "../../lib/contracts";
import { listingChainId } from "../../lib/constants";
import { flowAbi } from "../../lib/flows";
import { Button } from "../ui/Button";
import { TransactionFeedback } from "../common/FlowControls";

function amount(value: string) {
  if (!/^\d{1,18}(?:\.\d{1,18})?$/.test(value)) return 0n;
  return parseEther(value);
}

export function RentalForm({ propertyId }: { propertyId: bigint }) {
  const navigate = useNavigate();
  const target = contracts.rentalAgreement;
  const tx = useFlowTransaction(target, (receipt) => {
    const [created] = parseEventLogs({ abi: flowAbi, eventName: "RentalCreated", logs: receipt.logs.filter((log) => eqAddress(log.address, target)) });
    if (created?.args.rentalId) navigate("/rental/" + created.args.rentalId);
  });
  const [form, setForm] = useState({ tenant: "", rent: "", deposit: "", start: "", end: "" });
  const [error, setError] = useState("");
  const config = { abi: flowAbi, chainId: listingChainId, args: [propertyId] as const };
  const opts = { enabled: Boolean(contracts.propertyRegistry), refetchInterval: 12000 };
  const owner = useReadContract({ ...config, address: contracts.propertyRegistry, functionName: "ownerOfProperty", query: opts });
  const listing = useReadContract({ ...config, address: contracts.propertyRegistry, functionName: "statusOf", query: opts });
  const rentalOpts = { enabled: Boolean(target), refetchInterval: 12000 };
  const offer = useReadContract({ ...config, address: target, functionName: "offers", query: rentalOpts });
  const current = useReadContract({ ...config, address: target, functionName: "activeRental", query: rentalOpts });
  const [landlord, tenant, rent, deposit, start, end] = offer.data ?? [];
  const hasOffer = readyAddress(landlord) && eqAddress(landlord, owner.data);
  const isOwner = eqAddress(owner.data, tx.address);
  const disabled = tx.busy || Boolean(tx.disabledReason);
  const ready = start !== undefined && start > BigInt(Math.floor(Date.now() / 1000)) && listing.data === 0;

  return (
    <div className="space-y-4">
      {Boolean(current.data) && <Link to={"/rental/" + current.data} className="text-accent-soft underline">Open rental #{current.data?.toString()}</Link>}
      {!current.data && hasOffer && <>
        <p>{formatEther(rent ?? 0n)} ETH every 30 days · {formatEther(deposit ?? 0n)} ETH deposit</p>
        <p className="text-sm text-muted">{new Date(Number(start) * 1000).toLocaleString()} to {new Date(Number(end) * 1000).toLocaleString()}</p>
        {eqAddress(tenant, tx.address) ? <Button disabled={disabled || !ready} onClick={() => {
          if (rent !== undefined && deposit !== undefined && start !== undefined && end !== undefined) {
            tx.send("createRental", [propertyId, rent, start, end], deposit);
          }
        }}>Accept and fund deposit</Button> : <p className="text-sm text-muted">This offer is reserved for the named tenant.</p>}
        {isOwner && <Button variant="secondary" disabled={disabled} onClick={() => tx.send("cancelOffer", [propertyId])}>Cancel offer</Button>}
      </>}
      {!current.data && !hasOffer && !isOwner && <p className="text-sm text-muted">The owner has no rental offer for this listing.</p>}
      {!current.data && isOwner && listing.data === 0 && (
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          const startTime = Math.floor(new Date(form.start).getTime() / 1000);
          const endTime = Math.floor(new Date(form.end).getTime() / 1000);
          const tenantAddress = form.tenant.trim();
          const rentAmount = amount(form.rent);
          const depositAmount = amount(form.deposit);
          if (!readyAddress(tenantAddress) || eqAddress(tenantAddress, tx.address) || !rentAmount || !depositAmount ||
              !Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) || startTime <= Date.now() / 1000 || endTime <= startTime ||
              endTime - startTime > 5 * 365 * 86400) {
            setError("Use a different tenant wallet, positive ETH amounts, and a future date range of up to five years.");
            return;
          }
          setError("");
          tx.send("offerRental", [propertyId, tenantAddress, rentAmount, depositAmount, BigInt(startTime), BigInt(endTime)]);
        }}>
          <label className="grid gap-1 text-sm">Tenant wallet<input className="field" required value={form.tenant} onChange={(e) => setForm({ ...form, tenant: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">Rent per 30 days (ETH)<input className="field" required inputMode="decimal" value={form.rent} onChange={(e) => setForm({ ...form, rent: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">Deposit (ETH)<input className="field" required inputMode="decimal" value={form.deposit} onChange={(e) => setForm({ ...form, deposit: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">Start (local time)<input className="field" required type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">End (local time)<input className="field" required type="datetime-local" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></label>
          <Button type="submit" disabled={disabled}>{hasOffer ? "Replace rental offer" : "Publish rental offer"}</Button>
        </form>
      )}
      {(owner.isError || offer.isError || listing.isError || current.isError) && <p role="alert">Could not read rental availability.</p>}
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <TransactionFeedback tx={tx} />
    </div>
  );
}
