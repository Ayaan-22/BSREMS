import { run } from "hardhat";
import fs from "fs";

async function main() {
  const network = hre.network.name;
  const deployment = JSON.parse(fs.readFileSync(`deployments/${network}.json`, "utf8"));
  const constructorArguments: Record<string, string[]> = {
    PropertyToken: [deployment.deployer, deployment.feeCollector ?? deployment.deployer],
    RentalAgreement: [deployment.deployer, deployment.contracts.PropertyRegistry]
  };
  let failed = false;
  for (const [name, address] of Object.entries<string>(deployment.contracts)) {
    try {
      await run("verify:verify", { address, constructorArguments: constructorArguments[name] ?? [] });
      console.info(`Verified ${name}: ${address}`);
    } catch (error: any) {
      failed = true;
      console.warn(`Verification failed for ${name}: ${error.message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
