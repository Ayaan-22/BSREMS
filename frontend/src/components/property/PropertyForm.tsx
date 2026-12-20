import { FormEvent, useRef, useState } from "react";
import { useAccount, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { isAddress, parseEther, zeroAddress, type Hash } from "viem";
import { useIPFS } from "../../hooks/useIPFS";
import { contracts, propertyRegistryAbi } from "../../lib/contracts";
import { listingChainId } from "../../lib/constants";
import { Button } from "../ui/Button";

const maxFileSize = 5 * 1024 * 1024;

export function PropertyForm() {
  const { address, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const { authorize, uploadFile, pinMetadata } = useIPFS();
  const [details, setDetails] = useState({ name: "", price: "", city: "", description: "" });
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submission, setSubmission] = useState<{ hash: Hash; chainId: number }>();
  const running = useRef(false);
  const pinned = useRef<{ fingerprint: string; uri: string }>();
  const uploaded = useRef(new WeakMap<File, string>());
  const receipt = useWaitForTransactionReceipt({ hash: submission?.hash, chainId: submission?.chainId });
  const registry = contracts.propertyRegistry;
  const disabledReason = !address ? "Connect your wallet to list a property."
    : chainId !== listingChainId ? "Switch your wallet to the configured listing network."
    : !registry || !isAddress(registry) || registry === zeroAddress ? "The property registry address is unavailable."
    : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || submission || disabledReason || !address || !registry) return;
    setError("");
    if (!/^\d+(?:\.\d{1,18})?$/.test(details.price) || parseEther(details.price) <= 0n) {
      setError("Enter a positive ETH price with at most 18 decimal places.");
      return;
    }
    if (Object.values(details).some((value) => !value.trim())) {
      setError("Fill in the title, price, city, and description.");
      return;
    }
    if (photos.length > 4 || photos.some((file) => file.size > maxFileSize || !["image/jpeg", "image/png"].includes(file.type))) {
      setError("Choose up to four PNG or JPEG images of 5 MB each.");
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      const fingerprint = JSON.stringify([address, details]);
      let uri = pinned.current?.fingerprint === fingerprint ? pinned.current.uri : undefined;
      if (!uri) {
        const token = await authorize();
        const images: string[] = [];
        for (const file of photos) {
          let imageUri = uploaded.current.get(file);
          if (!imageUri) {
            imageUri = (await uploadFile.mutateAsync({ file, token })).uri;
            uploaded.current.set(file, imageUri);
          }
          images.push(imageUri);
        }
        uri = (await pinMetadata.mutateAsync({ token, metadata: {
          name: details.name.trim(), description: details.description.trim(), type: "residential",
          listing: "sale", price_eth: details.price, location: { city: details.city.trim() }, images
        } })).uri;
        pinned.current = { fingerprint, uri };
      }
      const hash = await writeContractAsync({
        account: address, chainId: listingChainId, address: registry, abi: propertyRegistryAbi,
        functionName: "listProperty", args: [uri, parseEther(details.price)]
      });
      setSubmission({ hash, chainId: listingChainId });
    } catch (problem) {
      const message = problem && typeof problem === "object" && "shortMessage" in problem
        ? String(problem.shortMessage)
        : problem instanceof Error ? problem.message : "Could not complete the listing.";
      setError(message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="glass ring-gradient grid gap-5 rounded-3xl p-6 md:p-8">
      <fieldset disabled={busy || Boolean(submission)} className="grid gap-5">
        <label className="grid gap-2">Title<input className="field" required maxLength={120} value={details.name} onChange={(e) => setDetails({ ...details, name: e.target.value })} /></label>
        <label className="grid gap-2">Price in ETH<input className="field" required maxLength={36} inputMode="decimal" value={details.price} onChange={(e) => setDetails({ ...details, price: e.target.value })} /></label>
        <label className="grid gap-2">City<input className="field" required maxLength={100} value={details.city} onChange={(e) => setDetails({ ...details, city: e.target.value })} /></label>
        <label className="grid gap-2">Description<textarea className="field min-h-32" required maxLength={2000} value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} /></label>
        <label className="grid gap-2">Photos (optional)
          <input className="field" type="file" accept="image/jpeg,image/png" multiple onChange={(e) => {
            setPhotos(Array.from(e.target.files ?? []));
            pinned.current = undefined;
          }} />
        </label>
      </fieldset>
      {disabledReason && <p className="text-muted">{disabledReason}</p>}
      {error && <p role="alert" className="text-red-300">{error}</p>}
      {submission && <div role="status" className="break-all text-muted">
        <p>{receipt.data?.status === "success" ? "Listing confirmed. It will appear once the indexer catches up."
          : receipt.data?.status === "reverted" ? "Transaction reverted."
          : receipt.isError ? "Confirmation unavailable. Check this transaction before trying again."
          : "Waiting for transaction confirmation."}</p>
        <p>{receipt.data?.transactionHash ?? submission.hash}</p>
      </div>}
      {receipt.data?.status === "reverted" && <Button type="button" variant="ghost" onClick={() => setSubmission(undefined)}>Edit and retry</Button>}
      <Button type="submit" variant="gold" disabled={Boolean(disabledReason) || busy || Boolean(submission)}>
        {busy ? "Preparing listing…" : "Submit to blockchain"}
      </Button>
    </form>
  );
}
