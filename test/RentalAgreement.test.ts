import { expect } from "chai";
import { ethers, upgrades } from "hardhat";

describe("RentalAgreement", function () {
  async function fixture() {
    const [admin, landlord, tenant, other] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory("PropertyRegistry");
    const registry = await upgrades.deployProxy(Registry, [admin.address], { kind: "uups" });
    await registry.connect(landlord).listProperty("ipfs://rental", ethers.parseEther("10"));
    const Rental = await ethers.getContractFactory("RentalAgreement");
    const rental = await Rental.deploy(admin.address, await registry.getAddress());
    await registry.grantRole(await registry.RENTAL_ROLE(), await rental.getAddress());
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    const start = now + 100;
    const end = start + 60 * 86400;
    const price = ethers.parseEther("0.1");
    const deposit = ethers.parseEther("0.2");
    const offer = () => rental.connect(landlord).offerRental(1, tenant.address, price, deposit, start, end);
    const accept = () => rental.connect(tenant).createRental(1, price, start, end, { value: deposit });
    return { registry, rental, admin, landlord, tenant, other, start, end, price, deposit, offer, accept };
  }

  it("requires the owner and named tenant to agree to identical terms", async function () {
    const { rental, registry, tenant, other, price, deposit, start, end, offer, accept } = await fixture();
    await expect(accept()).to.be.revertedWithCustomError(rental, "NotParticipant");
    await expect(rental.connect(other).offerRental(1, tenant.address, price, deposit, start, end))
      .to.be.revertedWithCustomError(rental, "NotParticipant");
    await offer();
    await expect(rental.connect(other).createRental(1, price, start, end, { value: deposit }))
      .to.be.revertedWithCustomError(rental, "NotParticipant");
    await expect(rental.connect(tenant).createRental(1, price + 1n, start, end, { value: deposit }))
      .to.be.revertedWithCustomError(rental, "InvalidAmount");
    await accept();
    expect(await registry.statusOf(1)).to.equal(1);
    expect(await rental.activeRental(1)).to.equal(1);
    expect(await rental.recentRentals(tenant.address)).to.deep.equal([1n]);
    await expect(offer()).to.be.revertedWithCustomError(rental, "InvalidStatus");
  });

  it("collects rent once per due period and credits a separate withdrawal", async function () {
    const { rental, landlord, tenant, other, start, end, price, offer, accept } = await fixture();
    await offer();
    await accept();
    await expect(rental.connect(tenant).payRent(1, { value: price })).to.be.revertedWithCustomError(rental, "InvalidStatus");
    await ethers.provider.send("evm_setNextBlockTimestamp", [start]);
    await expect(rental.connect(tenant).payRent(1, { value: price })).to.emit(rental, "RentPaid");
    await expect(rental.connect(tenant).payRent(1, { value: price })).to.be.revertedWithCustomError(rental, "InvalidStatus");
    expect(await rental.withdrawable(landlord.address)).to.equal(price);
    await expect(rental.connect(landlord).withdrawTo(other.address)).to.changeEtherBalance(other, price);
    expect(await rental.withdrawable(landlord.address)).to.equal(0);
    await ethers.provider.send("evm_setNextBlockTimestamp", [end]);
    await expect(rental.connect(tenant).payRent(1, { value: price })).to.be.revertedWithCustomError(rental, "InvalidStatus");
  });

  it("lets the arbiter resolve a dispute and returns the full deposit", async function () {
    const { rental, registry, tenant, landlord, admin, deposit, offer, accept } = await fixture();
    await offer();
    await accept();
    await rental.connect(tenant).raiseDispute(1);
    await expect(rental.connect(tenant).resolveDispute(1, true)).to.be.reverted;
    await rental.connect(admin).resolveDispute(1, true);
    await expect(rental.connect(landlord).raiseDispute(1)).to.be.revertedWithCustomError(rental, "InvalidStatus");
    await expect(rental.connect(tenant).releaseDeposit(1)).to.emit(rental, "DepositReleased").withArgs(1, deposit);
    expect(await registry.statusOf(1)).to.equal(0);
    expect(await rental.withdrawable(tenant.address)).to.equal(deposit);
  });

  it("keeps the tenant cancellation penalty fixed when claiming after expiry", async function () {
    const { rental, tenant, landlord, end, deposit, offer, accept } = await fixture();
    await offer();
    await accept();
    await rental.connect(tenant).terminateRental(1);
    await ethers.provider.send("evm_setNextBlockTimestamp", [end + 1]);
    await rental.connect(tenant).releaseDeposit(1);
    expect(await rental.withdrawable(landlord.address)).to.equal(deposit / 4n);
    expect(await rental.withdrawable(tenant.address)).to.equal(deposit - deposit / 4n);
    await expect(rental.connect(tenant).releaseDeposit(1)).to.be.revertedWithCustomError(rental, "InvalidAmount");
  });

  it("unlocks the property and credits the deposit after an unresolved dispute while paused", async function () {
    const { registry, rental, admin, landlord, tenant, deposit, offer, accept } = await fixture();
    await offer();
    await accept();
    await rental.connect(landlord).raiseDispute(1);
    const raised = await rental.disputeStartedAt(1);
    await rental.connect(admin).pause();
    await registry.connect(admin).pause();
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(raised) + 30 * 86400]);
    await rental.connect(tenant).terminateRental(1);
    await rental.connect(tenant).releaseDeposit(1);
    expect(await registry.statusOf(1)).to.equal(0);
    expect(await rental.withdrawable(tenant.address)).to.equal(deposit);
  });
});
