import { ethers } from "ethers";
import { EventLog } from "../models/EventLog.js";
import { IndexCursor } from "../models/IndexCursor.js";
import { PinnedMetadata } from "../models/PinnedMetadata.js";
import { Property } from "../models/Property.js";

const registryAbi = [
  "event PropertyListed(uint256 indexed id,address indexed owner,uint256 price)",
  "event PropertyUpdated(uint256 indexed id,uint256 newPrice,uint8 status)",
  "event PropertyVerified(uint256 indexed id)",
  "event OwnershipTransferred(uint256 indexed id,address from,address to)",
  "event PropertyDelisted(uint256 indexed id)",
  "function getProperty(uint256 id) view returns ((uint256 id,string ipfsMetadataHash,address owner,uint256 price,uint8 status,uint256 createdAt,uint256 updatedAt))",
  "function verifiedProperties(uint256 id) view returns (bool)",
  "function hasRole(bytes32,address) view returns (bool)"
];
const registryInterface = new ethers.Interface(registryAbi);
const statusNames = ["Active", "UnderContract", "Sold", "Delisted"];
let connection: ethers.JsonRpcProvider | undefined;

function provider() {
  if (!connection) {
    const request = new ethers.FetchRequest(process.env.SEPOLIA_RPC_URL || "http://127.0.0.1:8545");
    request.timeout = 10_000;
    connection = new ethers.JsonRpcProvider(request);
  }
  return connection;
}

export async function addressHasAdminAccess(address: string) {
  const registryAddress = process.env.PROPERTY_REGISTRY_ADDRESS;
  if (!registryAddress) return false;
  const registry = new ethers.Contract(registryAddress, registryAbi, provider());
  const [verifier, admin] = await Promise.all([
    registry.hasRole(ethers.id("VERIFIER_ROLE"), address),
    registry.hasRole(ethers.ZeroHash, address)
  ]);
  return verifier || admin;
}

export function startIndexer({
  onDemand,
  withDatabase
}: {
  onDemand: boolean;
  withDatabase: (job: () => Promise<void>) => Promise<void>;
}) {
  const registryAddress = process.env.PROPERTY_REGISTRY_ADDRESS;
  if (!registryAddress) return { requestSync() {}, async stop() {} };

  const rpc = provider();
  const registry = new ethers.Contract(registryAddress, registryAbi, rpc);
  const expectedChainId = Number(process.env.INDEXER_CHAIN_ID ?? (process.env.NODE_ENV === "production" ? 11155111 : 31337));
  const confirmations = Number(process.env.INDEXER_CONFIRMATIONS ?? (expectedChainId === 31337 ? 0 : 12));
  const startBlock = Number(process.env.INDEXER_START_BLOCK ?? 0);
  const deploymentId = [expectedChainId, registryAddress.toLowerCase()].join(":");
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;
  let deploymentChecked = false;
  let inFlight: Promise<void> | undefined;
  let nextAttemptAt = 0;

  async function syncBatch() {
    const network = await rpc.getNetwork();
    if (network.chainId !== BigInt(expectedChainId)) throw new Error("Indexer chain ID mismatch");
    if (!deploymentChecked) {
      if (await rpc.getCode(registryAddress!) === "0x") throw new Error("Registry contract missing");
      if (!onDemand) await Promise.all([Property.init(), EventLog.init()]);
      deploymentChecked = true;
    }
    const cursor = await IndexCursor.findOneAndUpdate(
      { _id: "registry" },
      { $setOnInsert: { deploymentId, nextBlock: startBlock } },
      { upsert: true, returnDocument: "after" }
    ).lean();
    if (cursor?.deploymentId !== deploymentId) throw new Error("Use a separate MongoDB database for this deployment");
    if (cursor.blockHash) {
      const previous = await rpc.getBlock(cursor.nextBlock - 1);
      if (previous?.hash !== cursor.blockHash) throw new Error("Indexer checkpoint changed on-chain; rebuild required");
    }
    const fromBlock = cursor?.nextBlock ?? startBlock;
    const safeHead = await rpc.getBlockNumber() - confirmations;
    if (fromBlock > safeHead) return false;
    const toBlock = Math.min(safeHead, fromBlock + 99);
    const target = await rpc.getBlock(toBlock);
    if (!target?.hash) throw new Error("Indexer target block unavailable");
    const logs = await rpc.getLogs({ address: registryAddress, fromBlock, toBlock });
    const touched = new Map<number, string>();
    const timestamps = new Map<number, Date>();

    for (const log of logs) {
      if (stopped) return false;
      const event = registryInterface.parseLog(log);
      if (!event) continue;
      const propertyId = Number(event.args[0]);
      if (!Number.isSafeInteger(propertyId)) throw new Error("Property ID exceeds supported range");
      let timestamp = timestamps.get(log.blockNumber);
      if (!timestamp) {
        const block = await rpc.getBlock(log.blockHash);
        if (!block) throw new Error("Indexed block unavailable");
        timestamp = new Date(block.timestamp * 1000);
        timestamps.set(log.blockNumber, timestamp);
      }
      const eventKey = [deploymentId, log.transactionHash, log.index].join(":");
      const args = Object.fromEntries(event.fragment.inputs.map((input, index) => {
        const value = event.args[index];
        return [input.name, typeof value === "bigint" ? value.toString() : input.type === "address" ? value.toLowerCase() : value];
      }));
      await EventLog.updateOne({ eventKey }, { $setOnInsert: {
        eventKey, txHash: log.transactionHash, contract: "PropertyRegistry", eventName: event.name,
        propertyId, args, blockNumber: log.blockNumber, blockTimestamp: timestamp, logIndex: log.index
      } }, { upsert: true });
      touched.set(propertyId, log.transactionHash);
    }

    for (const [propertyId, lastTxHash] of touched) {
      if (stopped) return false;
      const [record, verified] = await Promise.all([
        registry.getProperty(propertyId, { blockTag: toBlock }),
        registry.verifiedProperties(propertyId, { blockTag: toBlock })
      ]);
      const cid = record.ipfsMetadataHash.replace(/^ipfs:\/\//, "");
      const pinned = await PinnedMetadata.findById(cid).lean();
      await Property.updateOne({ propertyId }, {
        $set: {
          chainId: expectedChainId, owner: record.owner.toLowerCase(), priceWei: record.price.toString(),
          status: statusNames[Number(record.status)], verified, ipfsMetadataHash: record.ipfsMetadataHash,
          metadata: pinned?.data ?? {}, lastTxHash
        }
      }, { upsert: true });
    }

    if (!stopped) {
      if ((await rpc.getBlock(toBlock))?.hash !== target.hash) throw new Error("Indexer target changed on-chain; rebuild required");
      await IndexCursor.updateOne(
        { _id: "registry", deploymentId, nextBlock: fromBlock },
        { $set: { nextBlock: toBlock + 1, blockHash: target.hash } }
      );
    }
    return toBlock < safeHead;
  }

  async function tick() {
    let wait = 12_000;
    try {
      await withDatabase(async () => {
        const deadline = Date.now() + 20_000;
        let more = false;
        do {
          if (stopped) break;
          more = await syncBatch();
        } while (onDemand && more && !stopped && Date.now() < deadline);
        if (more) wait = onDemand ? 1000 : 250;
      });
      failures = 0;
    } catch (error) {
      failures++;
      wait = Math.min(300_000, 3000 * 2 ** Math.min(failures - 1, 8)) + Math.random() * 500;
      const kind = error instanceof Error && error.message.startsWith("Indexer") ? error.message : error instanceof Error ? error.name : "Unknown error";
      const retry = onDemand ? "retry on a request after" : "retry in";
      console.warn(`Indexer batch failed (${kind}); ${retry} ${Math.ceil(wait / 1000)}s (attempt ${failures})`);
    }
    nextAttemptAt = Date.now() + wait;
    if (!onDemand && !stopped) timer = setTimeout(requestSync, Math.ceil(wait));
  }

  function requestSync() {
    if (stopped || inFlight || (onDemand && Date.now() < nextAttemptAt)) return;
    inFlight = tick().finally(() => { inFlight = undefined; });
  }

  if (!onDemand) requestSync();
  return {
    requestSync,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
      rpc.destroy();
    }
  };
}
