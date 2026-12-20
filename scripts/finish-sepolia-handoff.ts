import assert from "node:assert/strict";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { ethers, artifacts, upgrades } from "hardhat";

async function main() {
  assert.equal((await ethers.provider.getNetwork()).chainId, 11155111n);
  const output = "deployments/sepolia.json";
  assert(!fs.existsSync(output), "Deployment receipt already exists");
  const manifest = JSON.parse(fs.readFileSync(".openzeppelin/sepolia.json", "utf8"));
  assert.equal(manifest.proxies.length, 2);
  const [deployer] = await ethers.getSigners();
  const admin = ethers.getAddress(process.env.CONTRACT_ADMIN!);
  const arbiter = ethers.getAddress(process.env.CONTRACT_ARBITER!);
  const verifier = ethers.getAddress(process.env.PROPERTY_VERIFIER || admin);
  const feeCollector = ethers.getAddress(process.env.FEE_COLLECTOR || admin);
  assert.equal(new Set([deployer.address, admin, arbiter]).size, 3);
  const [registryProxy, escrowProxy] = manifest.proxies;
  const registry = await ethers.getContractAt("PropertyRegistry", registryProxy.address);
  const escrow = await ethers.getContractAt("EscrowManager", escrowProxy.address);
  const token = await ethers.getContractAt("PropertyToken", await escrow.propertyToken());
  const rental = await ethers.getContractAt("RentalAgreement", ethers.getAddress(process.env.BSREMS_RESUME_RENTAL!));
  const [registryReceipt, escrowReceipt] = await Promise.all(
    [registryProxy.txHash, escrowProxy.txHash].map((hash) => ethers.provider.getTransactionReceipt(hash))
  );
  for (const [receipt, proxy] of [[registryReceipt, registryProxy], [escrowReceipt, escrowProxy]] as const) {
    assert(receipt && receipt.status === 1 && receipt.from === deployer.address && receipt.contractAddress === proxy.address);
    assert.equal(await upgrades.erc1967.getImplementationAddress(proxy.address),
      Object.values(manifest.impls).find((entry: any) => entry.address === expectedImplementation(proxy.address, manifest))?.address);
  }
  async function directCodeMatches(name: string, address: string) {
    assert.equal((await ethers.provider.getCode(address)).toLowerCase(), (await artifacts.readArtifact(name)).deployedBytecode.toLowerCase());
  }
  await directCodeMatches("PropertyToken", await token.getAddress());
  await directCodeMatches("RentalAgreement", await rental.getAddress());
  assert.equal(await escrow.registry(), await registry.getAddress());
  assert.equal(await rental.registry(), await registry.getAddress());
  assert.equal(await escrow.feeCollector(), feeCollector);
  assert(await rental.hasRole(await rental.ARBITER_ROLE(), arbiter));
  assert(await escrow.hasRole(await escrow.ARBITER_ROLE(), arbiter));
  assert(await registry.hasRole(await registry.VERIFIER_ROLE(), verifier));
  assert(await registry.hasRole(await registry.RENTAL_ROLE(), await rental.getAddress()));
  assert(await registry.hasRole(await registry.ESCROW_ROLE(), await escrow.getAddress()));
  assert(await token.hasRole(await token.ESCROW_CONTRACT(), await escrow.getAddress()));
  const contracts = [registry, token, escrow, rental];
  for (const target of contracts) assert(await target.hasRole(ethers.ZeroHash, admin));

  async function confirmed(label: string, sent: Promise<any>) {
    const tx = await sent;
    console.log(label, tx.hash);
    const receipt = await tx.wait(1, 180_000);
    assert(receipt && receipt.status === 1, label);
    return receipt.blockNumber as number;
  }

  async function verify(read: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try { if (await read()) return; } catch {}
      await delay(3000);
    }
    throw new Error("On-chain role verification did not settle");
  }

  if ((await escrow.owner()) !== admin) {
    assert.equal(await escrow.owner(), deployer.address);
    const block = await confirmed("Transfer escrow ownership", escrow.transferOwnership(admin));
    await verify(async () => await escrow.owner({ blockTag: block }) === admin);
  }
  const agentRole = await registry.AGENT_ROLE();
  if (await registry.hasRole(agentRole, deployer.address)) {
    const block = await confirmed("Remove deployer agent role", registry.revokeRole(agentRole, deployer.address));
    await verify(async () => !await registry.hasRole(agentRole, deployer.address, { blockTag: block }));
  }
  const names = ["PropertyRegistry", "PropertyToken", "EscrowManager", "RentalAgreement"] as const;
  for (const [index, target] of contracts.entries()) {
    if (await target.hasRole(ethers.ZeroHash, deployer.address)) {
      const block = await confirmed("Remove deployer admin from " + names[index], target.revokeRole(ethers.ZeroHash, deployer.address));
      await verify(async () => !await target.hasRole(ethers.ZeroHash, deployer.address, { blockTag: block }));
    }
  }
  assert(registryReceipt);
  const receipt = {
    network: "sepolia", deployer: deployer.address, feeCollector, admin, arbiter, verifier, chainId: 11155111,
    registryStartBlock: registryReceipt.blockNumber,
    contracts: Object.fromEntries(await Promise.all(contracts.map(async (c, i) => [names[i], await c.getAddress()])))
  };
  fs.writeFileSync(output, JSON.stringify(receipt, null, 2), { flag: "wx" });
  console.log(JSON.stringify(receipt, null, 2));
}

function expectedImplementation(proxy: string, manifest: any) {
  // The recovered deployment has two implementations recorded in transaction order.
  const implementations = Object.values(manifest.impls) as { address: string }[];
  assert.equal(implementations.length, 2);
  return implementations[manifest.proxies.findIndex((entry: any) => entry.address === proxy)].address;
}

main().catch((error) => { console.error(error.name, error.shortMessage || error.message); process.exitCode = 1; });
