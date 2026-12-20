import { useState } from "react";
import { useAccount, useReadContract } from "wagmi";
import { contracts } from "../../lib/contracts";
import { listingChainId } from "../../lib/constants";
import { flowAbi } from "../../lib/flows";
import { Link, useNavigate } from "react-router-dom";
import { agreementId } from "../../hooks/useFlowTransaction";
import { Button } from "../ui/Button";

export function AgreementLookup({ kind }: { kind: "escrow" | "rental" }) {
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault();
      const id = agreementId(value.trim());
      if (id) navigate("/" + kind + "/" + id);
    }}>
      <label className="grid gap-1 text-sm">{kind === "escrow" ? "Escrow ID" : "Rental ID"}
        <input className="field" maxLength={77} inputMode="numeric" value={value} onChange={(event) => setValue(event.target.value)} />
      </label>
      <Button type="submit" disabled={!agreementId(value.trim())}>Open</Button>
    </form>
  );
}

export function WalletAgreements({ kind }: { kind: "escrow" | "rental" }) {
  const { address } = useAccount();
  const target = kind === "escrow" ? contracts.escrowManager : contracts.rentalAgreement;
  const records = useReadContract({
    address: target, abi: flowAbi, chainId: listingChainId,
    functionName: kind === "escrow" ? "recentEscrows" : "recentRentals",
    args: address ? [address] : undefined,
    query: { enabled: Boolean(address && target), refetchInterval: 12000 }
  });
  if (!records.data?.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">Recent agreements for this wallet</p>
      <ul className="flex flex-wrap gap-3">
        {records.data.map((id) => <li key={id.toString()}><Link to={"/" + kind + "/" + id} className="text-accent-soft underline">#{id.toString()}</Link></li>)}
      </ul>
    </div>
  );
}
