# Deploy the Sepolia demo

The demo uses Sepolia contracts, a Render Node web service, a dedicated MongoDB database, and a Vercel Vite frontend. Use synthetic records and test ETH. Keep signing keys and private provider credentials in server settings or a local ignored `.env`.

## 1. Deploy contracts

Use Node 22 and pnpm 11.25.0. From the repository root, run `pnpm install --frozen-lockfile` and `pnpm test`. Set `PRIVATE_KEY` to a funded, dedicated Sepolia deployment wallet and `SEPOLIA_RPC_URL` to your server RPC URL in the root `.env`. Set `CONTRACT_ADMIN` to your governance wallet and `CONTRACT_ARBITER` to a different wallet. Both must differ from the deployer. Set `PROPERTY_VERIFIER` if verification should use a separate wallet. Run `pnpm deploy:sepolia` once and retain `deployments/sepolia.json`, the transaction receipts, and the OpenZeppelin network manifest. If deployment fails partway, review submitted transactions and the upgrade manifest before any retry.

## 2. Set up Vercel and Render

Create the Vercel project first so you know its production origin. Select Vite, Node 22, and `frontend` as the Root Directory. Enable access to workspace files outside that directory. Use `npm exec --yes --package=pnpm@11.25.0 -- pnpm install --frozen-lockfile` for installation, `npm exec --yes --package=pnpm@11.25.0 -- pnpm build` for the build, and `dist` for output.

In Render, create a Blueprint from `render.yaml`, or enter the same build, start, and health check settings in a Node Web Service. Leave its Root Directory blank so the shared lockfile is available. Set these values:

| Render variable | Value |
| --- | --- |
| `MONGODB_URI` | Dedicated MongoDB database URI. Allow network access from the Render service and use a database-specific user. |
| `FRONTEND_URL` | Exact Vercel production origin, without a trailing slash. |
| `SEPOLIA_RPC_URL` | Server RPC URL with historical `eth_call` and logs from the deployment block. |
| `PROPERTY_REGISTRY_ADDRESS` | `contracts.PropertyRegistry` from the deployment receipt. |
| `INDEXER_START_BLOCK` | `registryStartBlock` from the deployment receipt. |
| `JWT_SECRET` | Blueprint-generated secret or a unique random secret of at least 32 bytes. |
| `PINATA_JWT` | Optional scoped upload credential. Required for publishing listings with metadata in cloud environments. |
| `PIN_UPLOAD_WALLETS` | Comma-separated demo wallets allowed to pin listings and images. Required if Pinata is enabled. |
| `REDIS_URL` | Optional cache connection. |

Then set the Vercel production variables and deploy. Set `VITE_API_URL` to the Render origin, `VITE_CHAIN_ID=11155111`, and map the four contract addresses using [README.md](README.md). `VITE_SEPOLIA_RPC_URL` must be safe to expose to browsers. `VITE_WALLETCONNECT_PROJECT_ID` is optional. Rebuild after changing frontend variables.

Render Free sleeps after inactivity. The indexer catches up after wakeup, and the first API request can take longer than usual. Use one indexer and one database per registry deployment. Start with a fresh database for this version because the old event collection used a unique transaction hash index and accepted unsigned event data. Preserve the old database for review if it contains records you need.

## 3. Qualify the deployment

Use a fresh deployment. The agreement contracts add new lock and indexing state, and the rental and deed contracts are not upgradeable. Do not apply the new EscrowManager or PropertyRegistry implementation to older live state without a separate migration design, review, and rehearsal.

- Open the Render `/api/health` endpoint and confirm it returns HTTP 200. It checks MongoDB availability. Check Render logs and a recently confirmed listing separately to confirm indexing.
- Reload a Vercel deep link directly. Connect an injected wallet on Sepolia, publish a synthetic listing, and confirm the transaction and its eventual appearance in Browse after the confirmation delay.
- From a sale listing, connect the buyer on the configured chain, fund escrow, approve from the buyer and seller wallets, and confirm the registry changes ownership. Confirm the deed receipt ID and withdraw the seller proceeds. Repeat with a disputed or expired deal and confirm the buyer can withdraw the refund.
- From an active listing, publish a rental offer from the owner wallet for a named tenant. Accept before the start, enter the rental by ID, and confirm the property cannot enter a sale while rented. Pay rent during the first 30-day period, confirm landlord withdrawal, then end the lease and release/withdraw the deposit. Repeat with a dispute using the arbiter wallet.
- Restart Render, submit an on-chain update during the outage, then confirm it appears once with the correct property state after recovery.
- If the indexer reports a changed checkpoint, preserve the affected database and reindex into a fresh database from the deployment block. Review the fork and compare data before switching traffic.
- Keep mainnet deployment gated on the production findings in [AUDIT.md](AUDIT.md).

### Automated agreement rehearsal

After a fresh deployment, run the agreement suite with Hardhat. On Sepolia, use dedicated test wallets and set `SEPOLIA_BUYER_PRIVATE_KEY`, `SEPOLIA_SELLER_PRIVATE_KEY`, and `SEPOLIA_ARBITER_PRIVATE_KEY` in the invoking process. The deployer tops up these wallets with Sepolia ETH if needed. The arbiter key must match the deployment receipt. Keep private keys outside Git and hosted frontend settings.

```powershell
pnpm exec hardhat run scripts/test-sepolia-flows.ts --network sepolia
```

Review `deployments/sepolia-flows.json` for the outcome and per-step transaction hashes. If a live run stops partway, inspect its receipts and contract state before taking any retry action. The suite refuses to overwrite a prior live report. For time-dependent expiry scenarios use the local Hardhat tests. The automated agreement suite tests contracts and wallet signatures. The browser wallet walkthrough is a separate check.

### Railway Free: index on demand

Railway deployments default to `INDEXER_MODE=on-demand`. Requests for listings, portfolios, stats, or admin data start a bounded background catch-up. The health endpoint checks MongoDB but does not start indexing. Between requests the indexer sends no scheduled RPC calls, the MongoDB pool closes after 30 idle seconds, and the optional Redis cache is skipped in this mode.

Keep the same MongoDB database, chain ID, registry address, and deployment start block. Catch-up resumes at the persisted checkpoint, preserves the configured confirmation delay, and retries failed batches on later requests. API responses can show older data until confirmed events have been processed. If a backlog cannot finish in one catch-up window, subsequent requests continue it. A changed checkpoint or missing historical RPC data requires operator review.

Deploy Logs should show `Registry indexing mode: on-demand`, and a healthy `/api/health` should report `"indexerMode": "on-demand"`. Use Railway metrics to verify that the service actually sleeps and usage falls. Open pages that poll the API, other clients, and external monitors can still keep it awake. Hosts that need background indexing can explicitly set `INDEXER_MODE=continuous`.
