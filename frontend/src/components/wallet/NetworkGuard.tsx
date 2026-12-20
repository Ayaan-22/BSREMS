import { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useAccount, useSwitchChain } from "wagmi";
import { listingChainId, listingChainName } from "../../lib/constants";
import { Button } from "../ui/Button";

export function NetworkGuard({ children }: { children: ReactNode }) {
  const { chainId, isConnected } = useAccount();
  const { switchChain, isPending, isError } = useSwitchChain();
  if (isConnected && chainId !== listingChainId) {
    return (
      <div className="mx-auto mt-10 max-w-lg rounded-3xl border border-warning/30 bg-warning/[.06] p-8 text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-warning/15 text-warning">
          <AlertTriangle className="h-6 w-6" />
        </span>
        <p className="mt-5 font-display text-3xl text-white">Wrong network</p>
        <p className="mt-2 text-sm text-muted">Switch your wallet to {listingChainName} to use this deployment.</p>
        <div className="mt-6 flex justify-center gap-3">
          <Button disabled={isPending} onClick={() => switchChain({ chainId: listingChainId })}>Switch to {listingChainName}</Button>
        </div>
        {isError && <p role="alert" className="mt-3 text-sm text-muted">Select {listingChainName} in your wallet and try again.</p>}
      </div>
    );
  }
  return children;
}
