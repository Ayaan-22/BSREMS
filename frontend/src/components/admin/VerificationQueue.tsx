import { BadgeCheck, ShieldQuestion } from "lucide-react";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { keccak256, toHex } from "viem";
import { listingChainId } from "../../lib/constants";
import { contracts, propertyRegistryAbi } from "../../lib/contracts";
import { Link } from "react-router-dom";
import { usePropertySearch } from "../../hooks/usePropertyRegistry";
import { propertyTitle } from "../../lib/visuals";
import { AddressBadge } from "../common/AddressBadge";
import { EmptyState } from "../common/EmptyState";
import { EthAmount } from "../common/EthAmount";
import { Button } from "../ui/Button";
import { Card, CardTitle } from "../ui/Card";

/** Unverified active listings, read from the public listing endpoint. */
export function VerificationQueue() {
  const { data, isError, isPending } = usePropertySearch({ limit: 50, status: "Active" });
  const pending = (data?.items ?? []).filter((item) => !item.verified);

  return (
    <Card>
      <CardTitle icon={<ShieldQuestion className="h-4 w-4" />} action={<span className="rounded-full bg-gold/10 px-3 py-1 font-mono text-[11px] text-gold-soft">{pending.length} pending</span>}>
        Verification queue
      </CardTitle>
      {isPending ? <p role="status">Loading listings…</p> : isError ? <p role="alert">Could not load listings.</p> : pending.length === 0 ? (
        <EmptyState icon={<BadgeCheck className="h-6 w-6" />} title="All caught up" hint="Every active listing has been verified." />
      ) : (
        <ul className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
          {pending.map((item) => (
            <li key={item._id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[.06] bg-white/[.02] px-4 py-3 transition hover:border-white/15">
              <div className="flex items-center gap-4">
                <span className="font-mono text-xs text-slate-500">#{item.propertyId}</span>
                <Link to={`/property/${item._id}`} className="font-medium text-white hover:text-accent-soft">
                  {propertyTitle(item)}
                </Link>
                <EthAmount value={item.priceWei} className="hidden text-sm sm:inline-flex" />
              </div>
              <div className="flex items-center gap-3">
                <AddressBadge address={item.owner} className="hidden md:inline-flex" />
                <VerifyButton propertyId={item.propertyId} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function VerifyButton({ propertyId }: { propertyId?: number }) {
  const { address, chainId } = useAccount();
  const registry = contracts.propertyRegistry;
  const { data: canVerify } = useReadContract({
    chainId: listingChainId, address: registry, abi: propertyRegistryAbi,
    functionName: "hasRole", args: address ? [keccak256(toHex("VERIFIER_ROLE")), address] : undefined,
    query: { enabled: Boolean(registry && address && chainId === listingChainId) }
  });
  const { writeContract, isPending, data: hash, error } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: listingChainId });
  const disabled = !address || chainId !== listingChainId || !canVerify || !registry || !propertyId || isPending
    || (Boolean(hash) && receipt.data?.status !== "reverted");
  return (
    <div>
      <Button size="sm" type="button" disabled={disabled} title={canVerify ? undefined : "Connect a verifier wallet on the configured chain."} onClick={() => {
        if (disabled || !address || !registry || !propertyId) return;
        writeContract({ account: address, chainId: listingChainId, address: registry, abi: propertyRegistryAbi,
          functionName: "verifyProperty", args: [BigInt(propertyId)] });
      }}>{isPending ? "Check wallet" : receipt.data?.status === "success" ? "Confirmed" : hash && !receipt.data ? "Submitted" : "Verify"}</Button>
      {error && <p role="alert" className="text-red-300">Verification transaction failed.</p>}
      {receipt.data?.status === "reverted" && <p role="alert" className="text-red-300">Transaction reverted.</p>}
    </div>
  );
}
