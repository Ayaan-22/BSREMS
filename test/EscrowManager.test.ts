import { expect } from "chai";
import { ethers, upgrades } from "hardhat";

describe("EscrowManager", function () {
  async function fixture() {
    const [admin, seller, buyer, arbiter, feeCollector, other] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory("PropertyRegistry");
    const registry = await upgrades.deployProxy(Registry, [admin.address], { kind: "uups" });
    const Token = await ethers.getContractFactory("PropertyToken");
    const token = await Token.deploy(admin.address, feeCollector.address);
    const Escrow = await ethers.getContractFactory("EscrowManager");
    const escrow = await upgrades.deployProxy(
      Escrow,
      [admin.address, await registry.getAddress(), await token.getAddress(), feeCollector.address],
      { kind: "uups" }
    );
    await registry.grantRole(await registry.ESCROW_ROLE(), await escrow.getAddress());
    await token.grantRole(await token.ESCROW_CONTRACT(), await escrow.getAddress());
    await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter.address);
    await registry.connect(seller).listProperty("ipfs://meta", ethers.parseEther("1"));
    return { registry, token, escrow, admin, seller, buyer, arbiter, feeCollector, other };
  }

  it("completes happy path and deducts fee", async function () {
    const { registry, token, escrow, seller, buyer, other } = await fixture();
    await escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") });
    await escrow.connect(buyer).approveDeal(1);
    await expect(escrow.connect(seller).approveDeal(1)).to.emit(escrow, "EscrowCompleted");
    const record = await escrow.escrows(1);
    expect(record.status).to.equal(2);
    expect(await escrow.accruedFees()).to.equal(ethers.parseEther("0.02"));
    expect(await escrow.withdrawable(seller.address)).to.equal(ethers.parseEther("0.98"));
    expect(await registry.getPropertiesByOwner(seller.address)).to.deep.equal([]);
    expect(await registry.getPropertiesByOwner(buyer.address)).to.deep.equal([1n]);
    const deed = await token.propertyToToken(1);
    expect(await token.tokenURI(deed)).to.equal("ipfs://meta");
    await expect(token.connect(buyer).transferFrom(buyer.address, other.address, deed))
      .to.be.revertedWithCustomError(token, "DeedIsSettlementReceipt");
  });

  it("refunds after deadline expiry", async function () {
    const { registry, escrow, seller, buyer } = await fixture();
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    await escrow.connect(buyer).createEscrow(1, seller.address, now + 2, { value: ethers.parseEther("1") });
    await ethers.provider.send("evm_setNextBlockTimestamp", [now + 3]);
    await expect(escrow.connect(buyer).cancelEscrow(1)).to.emit(escrow, "EscrowRefunded");
    expect(await registry.statusOf(1)).to.equal(0);
  });

  it("reopens the listing after a pending escrow is cancelled", async function () {
    const { registry, escrow, seller, buyer, other } = await fixture();
    await escrow.connect(buyer).createEscrow(1, seller.address, 0);
    expect(await registry.statusOf(1)).to.equal(0);
    await escrow.connect(seller).cancelEscrow(1);
    expect(await registry.statusOf(1)).to.equal(0);
    expect(await escrow.propertyEscrow(1)).to.equal(0);
    await escrow.connect(other).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") });
    expect(await escrow.propertyEscrow(1)).to.equal(2);
  });

  it("resolves disputes for buyer or seller", async function () {
    const { escrow, seller, buyer, arbiter } = await fixture();
    await escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") });
    await escrow.connect(seller).raiseDispute(1);
    await expect(escrow.connect(arbiter).resolveDispute(1, false)).to.emit(escrow, "EscrowRefunded");
  });

  it("rejects a stale quote before locking the property", async function () {
    const { registry, escrow, seller, buyer } = await fixture();
    await escrow.connect(buyer).createEscrow(1, seller.address, 0);
    await registry.connect(seller).updateProperty(1, "ipfs://meta", ethers.parseEther("2"));
    await expect(escrow.connect(buyer).depositFunds(1, { value: ethers.parseEther("1") }))
      .to.be.revertedWithCustomError(escrow, "InvalidAmount");
    expect(await registry.statusOf(1)).to.equal(0);
  });

  it("locks only funded deals and permits an expired dispute refund while paused", async function () {
    const { registry, escrow, seller, buyer, other, admin } = await fixture();
    const payment = ethers.parseEther("1");
    await escrow.connect(other).createEscrow(1, seller.address, 0);
    await escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: payment });
    await escrow.connect(other).cancelEscrow(1);
    expect(await escrow.propertyEscrow(1)).to.equal(2n);
    await escrow.connect(seller).raiseDispute(2);
    const record = await escrow.escrows(2);
    await escrow.connect(admin).pause();
    await registry.connect(admin).pause();
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(record.deadline) + 30 * 86400]);
    await escrow.connect(buyer).cancelEscrow(2);
    expect(await registry.statusOf(1)).to.equal(0);
    await expect(escrow.connect(buyer).withdrawTo(other.address)).to.changeEtherBalance(other, payment);
    expect(await escrow.withdrawable(buyer.address)).to.equal(0);
  });

  it("prevents a rental and funded escrow from holding the same property", async function () {
    const { registry, escrow, seller, buyer, other, admin } = await fixture();
    const Rental = await ethers.getContractFactory("RentalAgreement");
    const rental = await Rental.deploy(admin.address, await registry.getAddress());
    await registry.grantRole(await registry.RENTAL_ROLE(), await rental.getAddress());
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    const start = now + 100;
    const end = now + 86400;
    await rental.connect(seller).offerRental(1, other.address, 1n, 1n, start, end);
    await rental.connect(other).createRental(1, 1n, start, end, { value: 1n });
    await expect(escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") }))
      .to.be.revertedWithCustomError(escrow, "InvalidStatus");
    await rental.connect(other).terminateRental(1);
    await rental.connect(seller).offerRental(1, other.address, 1n, 1n, start, end);
    await escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") });
    await expect(rental.connect(other).createRental(1, 1n, start, end, { value: 1n }))
      .to.be.revertedWithCustomError(registry, "NotTransferable");
  });

  it("rejects non-participant approval or dispute", async function () {
    const { escrow, seller, buyer, other } = await fixture();
    await escrow.connect(buyer).createEscrow(1, seller.address, 0, { value: ethers.parseEther("1") });
    await expect(escrow.connect(other).approveDeal(1)).to.be.revertedWithCustomError(escrow, "NotParticipant");
    await expect(escrow.connect(other).raiseDispute(1)).to.be.revertedWithCustomError(escrow, "NotParticipant");
  });
});
