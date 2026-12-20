import { Interface, type InterfaceAbi } from "ethers";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useWaitForTransactionReceipt, useSendTransaction } from "wagmi";
import { BaseError, isAddress, zeroAddress, type Address, type ContractFunctionArgs, type ContractFunctionName, type TransactionReceipt } from "viem";
import { listingChainId } from "../lib/constants";
import { flowAbi } from "../lib/flows";

const encoder = new Interface(flowAbi as unknown as InterfaceAbi);

type FlowWrite = ContractFunctionName<typeof flowAbi, "nonpayable" | "payable">;

export const eqAddress = (first?: string, second?: string) =>
  Boolean(first && second && first.toLowerCase() === second.toLowerCase());

export function agreementId(value?: string) {
  if (!value || !/^[1-9]\d{0,76}$/.test(value)) return undefined;
  return BigInt(value);
}

export function readyAddress(value?: string): value is Address {
  return Boolean(value && isAddress(value) && !eqAddress(value, zeroAddress));
}

export function useFlowTransaction(target?: Address, onConfirmed?: (receipt: TransactionReceipt) => void) {
  const { address, chainId } = useAccount();
  const write = useSendTransaction();
  const query = useQueryClient();
  const result = useWaitForTransactionReceipt({ hash: write.data, chainId: listingChainId });
  const processed = useRef<string>();
  const sent = useRef(false);
  const receipt = result.data;

  useEffect(() => {
    if (!receipt || processed.current === receipt.transactionHash) return;
    processed.current = receipt.transactionHash;
    sent.current = false;
    if (receipt.status === "success") {
      void query.invalidateQueries();
      onConfirmed?.(receipt);
    }
  }, [receipt, query, onConfirmed]);

  const disabledReason = !address ? "Connect a wallet to continue."
    : chainId !== listingChainId ? "Switch to the configured network."
    : !readyAddress(target) ? "This contract address is unavailable."
    : "";
  const busy = write.isPending || Boolean(write.data && !receipt);

  function send<Name extends FlowWrite>(
    functionName: Name,
    args: ContractFunctionArgs<typeof flowAbi, "nonpayable" | "payable", Name>,
    value?: bigint
  ) {
    if (sent.current || busy || disabledReason || !address || !target) return;
    const data = encoder.encodeFunctionData(functionName, args as readonly unknown[]) as `0x${string}`;
    sent.current = true;
    write.sendTransaction({ account: address, chainId: listingChainId, to: target, data, value }, {
      onError: () => { sent.current = false; }
    });
  }

  return {
    address, disabledReason, busy, send, hash: write.data,
    error: (write.error instanceof BaseError ? write.error.shortMessage : write.error?.message) || (receipt?.status === "reverted" ? "Transaction reverted."
      : result.isError ? "Confirmation is unavailable. Check the transaction using its hash." : ""),
    status: write.isPending ? "Confirm the transaction in your wallet."
      : receipt?.status === "success" ? "Transaction confirmed."
      : write.data && !receipt ? "Transaction submitted." : ""
  };
}

export type FlowTransaction = ReturnType<typeof useFlowTransaction>;
