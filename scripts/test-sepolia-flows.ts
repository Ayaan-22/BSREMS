import assert from "node:assert/strict";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { type TransactionResponse, type TransactionReceipt, type Signer, type Log } from "ethers";
import { ethers, network } from "hardhat";

const deploymentPath = `deployments/${network.name}.json`;
const receiptPath = `deployments/${network.name}-flows.json`;
const gasFloat = ethers.parseEther("0.005");
const salePrice = ethers.parseEther("0.00001");
const rent = ethers.parseEther("0.000005");
const deposit = ethers.parseEther("0.00002");

async function main() {
  assert(["localhost", "sepolia"].includes(network.name), "Use localhost or Sepolia");
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  const { chainId } = await ethers.provider.getNetwork();
  const local = network.name === "localhost";
  assert.equal(chainId, local ? 31337n : 11155111n);
  assert.equal(Number(chainId), deployment.chainId);
  const [deployer, , localArbiter, localSeller, localBuyer] = await ethers.getSigners();
  assert.equal(await deployer.getAddress(), deployment.deployer);
  function liveSigner(key: string): Signer {
    const secret = process.env[key];
    if (!secret) throw new Error("Missing test wallet: " + key);
    return new ethers.NonceManager(new ethers.Wallet(secret, ethers.provider));
  }
  const buyer = local ? localBuyer : liveSigner("SEPOLIA_BUYER_PRIVATE_KEY");
  const seller = local ? localSeller : liveSigner("SEPOLIA_SELLER_PRIVATE_KEY");
  const arbiter = local ? localArbiter : liveSigner("SEPOLIA_ARBITER_PRIVATE_KEY");
  const [buyerAddress, sellerAddress, arbiterAddress] = await Promise.all(
    [buyer, seller, arbiter].map((account) => account.getAddress())
  );
  assert.equal(arbiterAddress, deployment.arbiter);
  assert.equal(new Set([buyerAddress, sellerAddress, arbiterAddress, deployment.deployer, deployment.admin]).size, 5);

  const registry = await ethers.getContractAt("PropertyRegistry", deployment.contracts.PropertyRegistry);
  const escrow = await ethers.getContractAt("EscrowManager", deployment.contracts.EscrowManager);
  const rental = await ethers.getContractAt("RentalAgreement", deployment.contracts.RentalAgreement);
  const token = await ethers.getContractAt("PropertyToken", deployment.contracts.PropertyToken);
  assert(await escrow.hasRole(await escrow.ARBITER_ROLE(), arbiterAddress));
  assert(await rental.hasRole(await rental.ARBITER_ROLE(), arbiterAddress));
  const report = {
    chainId: Number(chainId), deployment: deployment.contracts, buyer: buyerAddress, seller: sellerAddress, arbiter: arbiterAddress,
    outcome: "running", steps: [] as Array<{ step: string; hash: string; block?: number }>
  };
  fs.writeFileSync(receiptPath, JSON.stringify(report, null, 2), { flag: local ? "w" : "wx" });
  const save = () => fs.writeFileSync(receiptPath, JSON.stringify(report, null, 2));

  let checkpoint: number | undefined;
  const atReceipt = () => ({ blockTag: checkpoint });

  async function commit(step: string, submission: Promise<TransactionResponse>): Promise<TransactionReceipt> {
    const sent = await submission;
    const entry = { step, hash: sent.hash, block: undefined as number | undefined };
    report.steps.push(entry);
    save();
    const tx = await sent.wait(1, 180_000);
    assert(tx && tx.status === 1, step);
    entry.block = tx.blockNumber;
    checkpoint = tx.blockNumber;
    save();
    console.log(step + ": " + tx.hash);
    return tx;
  }

  function idFrom(receipt: TransactionReceipt, contract: typeof registry | typeof escrow | typeof rental, eventName: string) {
    for (const log of receipt.logs as Log[]) {
      if (log.address.toLowerCase() !== String(contract.target).toLowerCase()) continue;
      const event = contract.interface.parseLog(log);
      if (event?.name === eventName) return event.args[0] as bigint;
    }
    throw new Error("Missing event " + eventName);
  }

  async function blockTime() {
    const block = await ethers.provider.getBlock("latest");
    assert(block);
    return block.timestamp;
  }

  async function waitForTime(timestamp: number) {
    if (local) {
      await ethers.provider.send("evm_setNextBlockTimestamp", [timestamp]);
      await ethers.provider.send("evm_mine", []);
      return;
    }
    const stop = Date.now() + 240_000;
    while (await blockTime() < timestamp) {
      assert(Date.now() < stop, "Timed out waiting for rental start");
      await delay(5_000);
    }
  }

  try {
    if (!local) {
      for (const [name, address] of [["buyer", buyerAddress], ["seller", sellerAddress], ["arbiter", arbiterAddress]]) {
        const balance = await ethers.provider.getBalance(address);
        if (balance < gasFloat) {
          await commit("Fund " + name, deployer.sendTransaction({ to: address, value: gasFloat - balance }));
        }
      }
    }

    async function listing(label: string) {
      const receipt = await commit("List " + label, registry.connect(seller).listProperty("ipfs://synthetic-sepolia-flow-" + label, salePrice));
      return idFrom(receipt, registry, "PropertyListed");
    }

    async function fundEscrow(label: string, propertyId: bigint) {
      const receipt = await commit("Fund " + label, escrow.connect(buyer).createEscrow(propertyId, sellerAddress, 0, { value: salePrice }));
      assert.equal(await registry.statusOf(propertyId, atReceipt()), 1n);
      return idFrom(receipt, escrow, "EscrowCreated");
    }

    const sold = await listing("sale");
    const saleId = await fundEscrow("sale escrow", sold);
    await commit("Buyer approves sale", escrow.connect(buyer).approveDeal(saleId));
    await commit("Seller approves sale", escrow.connect(seller).approveDeal(saleId));
    assert.equal((await escrow.escrows(saleId, atReceipt())).status, 2n);
    assert.equal(await registry.ownerOfProperty(sold, atReceipt()), buyerAddress);
    assert.equal(await token.ownerOf(await token.propertyToToken(sold, atReceipt()), atReceipt()), buyerAddress);
    assert.equal(await escrow.withdrawable(sellerAddress, atReceipt()), salePrice - (salePrice * 200n) / 10_000n);
    await commit("Seller withdraws sale payout", escrow.connect(seller).withdrawTo(sellerAddress));
    assert.equal(await escrow.withdrawable(sellerAddress, atReceipt()), 0n);

    const refundable = await listing("escrow-dispute");
    const escrowDisputeId = await fundEscrow("disputed escrow", refundable);
    await commit("Buyer disputes escrow", escrow.connect(buyer).raiseDispute(escrowDisputeId));
    await commit("Arbiter credits refund", escrow.connect(arbiter).resolveDispute(escrowDisputeId, false));
    assert.equal(await registry.statusOf(refundable, atReceipt()), 0n);
    assert.equal(await escrow.withdrawable(buyerAddress, atReceipt()), salePrice);
    await commit("Buyer withdraws escrow refund", escrow.connect(buyer).withdrawTo(buyerAddress));
    assert.equal(await escrow.withdrawable(buyerAddress, atReceipt()), 0n);

    const unit = await listing("rental");
    const start = await blockTime() + (local ? 30 : 150);
    const end = start + 31 * 86400;
    await commit("Landlord offers rental", rental.connect(seller).offerRental(unit, buyerAddress, rent, deposit, start, end));
    const accepted = await commit("Tenant accepts and funds deposit",
      rental.connect(buyer).createRental(unit, rent, start, end, { value: deposit }));
    const rentalId = idFrom(accepted, rental, "RentalCreated");
    assert.equal(await rental.activeRental(unit, atReceipt()), rentalId);
    assert.equal(await registry.statusOf(unit, atReceipt()), 1n);
    await waitForTime(start);
    await commit("Tenant pays rent", rental.connect(buyer).payRent(rentalId, { value: rent }));
    assert.equal((await rental.getRentPaymentHistory(rentalId, atReceipt())).length, 1);
    assert.equal(await rental.withdrawable(sellerAddress, atReceipt()), rent);
    await commit("Landlord withdraws rent", rental.connect(seller).withdrawTo(sellerAddress));
    await commit("Tenant ends lease early", rental.connect(buyer).terminateRental(rentalId));
    await commit("Tenant releases split deposit", rental.connect(buyer).releaseDeposit(rentalId));
    assert.equal(await rental.withdrawable(sellerAddress, atReceipt()), deposit / 4n);
    assert.equal(await rental.withdrawable(buyerAddress, atReceipt()), deposit - deposit / 4n);
    await commit("Landlord withdraws penalty", rental.connect(seller).withdrawTo(sellerAddress));
    await commit("Tenant withdraws deposit balance", rental.connect(buyer).withdrawTo(buyerAddress));
    assert.equal(await registry.statusOf(unit, atReceipt()), 0n);

    const disputed = await listing("rental-dispute");
    const disputedStart = await blockTime() + (local ? 30 : 150);
    const disputedEnd = disputedStart + 31 * 86400;
    await commit("Landlord offers second rental", rental.connect(seller).offerRental(disputed, buyerAddress, rent, deposit, disputedStart, disputedEnd));
    const second = await commit("Tenant accepts second rental",
      rental.connect(buyer).createRental(disputed, rent, disputedStart, disputedEnd, { value: deposit }));
    const disputedId = idFrom(second, rental, "RentalCreated");
    await commit("Tenant disputes rental", rental.connect(buyer).raiseDispute(disputedId));
    await commit("Arbiter closes disputed rental", rental.connect(arbiter).resolveDispute(disputedId, true));
    await commit("Tenant releases full deposit", rental.connect(buyer).releaseDeposit(disputedId));
    assert.equal(await rental.withdrawable(buyerAddress, atReceipt()), deposit);
    await commit("Tenant withdraws full deposit", rental.connect(buyer).withdrawTo(buyerAddress));
    assert.equal(await registry.statusOf(disputed, atReceipt()), 0n);
    assert.equal(await rental.withdrawable(buyerAddress, atReceipt()), 0n);
    assert.equal(await rental.withdrawable(sellerAddress, atReceipt()), 0n);
    report.outcome = "passed";
    save();
  } catch (error) {
    report.outcome = "failed";
    save();
    throw error;
  }
}

main().catch((error: unknown) => {
  // Provider errors can contain private RPC URLs or raw signed transactions.
  const failure = error as { name?: string; code?: string; shortMessage?: string };
  console.error(failure.name, failure.code || "", failure.shortMessage || "");
  process.exitCode = 1;
});
