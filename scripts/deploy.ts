import { ethers, upgrades } from "hardhat";
import fs from "fs";
import path from "path";

async function main() {
  const deploymentPath = path.join("deployments", `${hre.network.name}.json`);
  if (hre.network.name === "sepolia" && fs.existsSync(deploymentPath)) {
    throw new Error("Sepolia deployment receipt already exists. Review that deployment before creating another.");
  }
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("Configure a funded testnet deployer");
  function configuredWallet(key: string, fallback: string) {
    const value = process.env[key] || fallback;
    if (!ethers.isAddress(value) || value === ethers.ZeroAddress) throw new Error("Invalid " + key);
    return ethers.getAddress(value);
  }

  const admin = configuredWallet("CONTRACT_ADMIN", deployer.address);
  const arbiter = configuredWallet("CONTRACT_ARBITER", deployer.address);
  const verifier = configuredWallet("PROPERTY_VERIFIER", admin);
  const feeCollector = configuredWallet("FEE_COLLECTOR", admin);
  if (hre.network.name === "sepolia" && (admin === deployer.address || arbiter === admin || arbiter === deployer.address)) {
    throw new Error("Use distinct deployment, contract admin, and arbiter wallets on Sepolia");
  }

  const Registry = await ethers.getContractFactory("PropertyRegistry");
  const registry = await upgrades.deployProxy(Registry, [deployer.address], { kind: "uups" });
  await registry.waitForDeployment();
  const registryReceipt = await registry.deploymentTransaction()?.wait();
  if (!registryReceipt) throw new Error("Could not read registry deployment block");

  const Token = await ethers.getContractFactory("PropertyToken");
  const token = await Token.deploy(deployer.address, feeCollector);
  await token.waitForDeployment();

  const Escrow = await ethers.getContractFactory("EscrowManager");
  const escrow = await upgrades.deployProxy(
    Escrow,
    [deployer.address, await registry.getAddress(), await token.getAddress(), feeCollector],
    { kind: "uups" }
  );
  await escrow.waitForDeployment();

  const Rental = await ethers.getContractFactory("RentalAgreement");
  const rental = await Rental.deploy(deployer.address, await registry.getAddress());
  await rental.waitForDeployment();

  await (await registry.grantRole(await registry.RENTAL_ROLE(), await rental.getAddress())).wait();
  const escrowRole = await registry.ESCROW_ROLE();
  await (await registry.grantRole(escrowRole, await escrow.getAddress())).wait();
  const tokenEscrowRole = await token.ESCROW_CONTRACT();
  await (await token.grantRole(tokenEscrowRole, await escrow.getAddress())).wait();

  const adminRole = ethers.ZeroHash;
  const verifierRole = await registry.VERIFIER_ROLE();
  const escrowArbiter = await escrow.ARBITER_ROLE();
  const rentalArbiter = await rental.ARBITER_ROLE();
  if (verifier !== deployer.address) {
    await (await registry.grantRole(verifierRole, verifier)).wait();
    await (await registry.revokeRole(verifierRole, deployer.address)).wait();
  }
  if (arbiter !== deployer.address) {
    await (await escrow.grantRole(escrowArbiter, arbiter)).wait();
    await (await rental.grantRole(rentalArbiter, arbiter)).wait();
    await (await escrow.revokeRole(escrowArbiter, deployer.address)).wait();
    await (await rental.revokeRole(rentalArbiter, deployer.address)).wait();
  }
  if (admin !== deployer.address) {
    for (const contract of [registry, token, escrow, rental]) {
      const grant = await (await contract.grantRole(adminRole, admin)).wait();
      if (!grant || !(await contract.hasRole(adminRole, admin, { blockTag: grant.blockNumber }))) throw new Error("Admin handoff failed");
    }
    const handoff = await (await escrow.transferOwnership(admin)).wait();
    if (!handoff || (await escrow.owner({ blockTag: handoff.blockNumber })) !== admin) throw new Error("Escrow owner handoff failed");
    await (await registry.revokeRole(await registry.AGENT_ROLE(), deployer.address)).wait();
    for (const contract of [registry, token, escrow, rental]) {
      await (await contract.revokeRole(adminRole, deployer.address)).wait();
    }
  }

  if (!(await registry.hasRole(verifierRole, verifier)) ||
      !(await rental.hasRole(rentalArbiter, arbiter)) ||
      !(await escrow.hasRole(escrowArbiter, arbiter)) ||
      !(await registry.hasRole(escrowRole, await escrow.getAddress())) ||
      !(await registry.hasRole(await registry.RENTAL_ROLE(), await rental.getAddress())) ||
      !(await token.hasRole(tokenEscrowRole, await escrow.getAddress()))) {
    throw new Error("Deployed contract role verification failed");
  }
  if (admin !== deployer.address) {
    const verifiedBlock = await ethers.provider.getBlockNumber();
    for (const contract of [registry, token, escrow, rental]) {
      if (await contract.hasRole(adminRole, deployer.address, { blockTag: verifiedBlock })) throw new Error("Deployer still holds admin role");
    }
  }

  const deployment = {
    network: hre.network.name,
    deployer: deployer.address,
    feeCollector,
    admin,
    arbiter,
    verifier,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    registryStartBlock: registryReceipt.blockNumber,
    contracts: {
      PropertyRegistry: await registry.getAddress(),
      EscrowManager: await escrow.getAddress(),
      PropertyToken: await token.getAddress(),
      RentalAgreement: await rental.getAddress()
    }
  };

  fs.mkdirSync("deployments", { recursive: true });
  fs.writeFileSync(deploymentPath, JSON.stringify(deployment, null, 2));
  console.info(JSON.stringify(deployment, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
