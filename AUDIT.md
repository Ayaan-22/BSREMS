# BSREMS Pro release review

## Scope and evidence

The source review covered the Solidity state transitions, Express routes and authentication, Vite wallet integration, dependency lockfile, and the Sepolia, Render, and Vercel deployment path. The changes prepare a synthetic testnet demo. Production qualification is open.

| Area | Current behavior |
| --- | --- |
| API authentication | Startup requires a random JWT secret. A wallet challenge includes the application origin and wallet. A conditional MongoDB update makes nonce use atomic. Privileged API routes check the current database role. |
| API requests | The unsigned webhook has been removed. The API limits authentication, upload and general traffic, bounds JSON and multipart payloads, validates listing metadata, and uses a MongoDB readiness check. Cloud uploads require an approved demo wallet. Uploaded media is limited to JPEG/PNG and stored publicly when Pinata is enabled. |
| Recovery | MongoDB startup uses bounded retry. Redis reconnects in the background. The indexer retries failed batches with capped backoff, writes a durable block checkpoint after persistence, and deduplicates events by transaction hash and log index. |
| Chain state | Registry snapshots drive listing owner, price, verification, and status. Unfunded escrow keeps listings open, funded deals use a quoted price and fee, and payout credits separate settlement from transfers. Rental offers require the owner and named tenant to agree to the same terms. Timed exits, pull withdrawals, and contract-owned property locks keep one workflow from overriding the other. Both UUPS implementation contracts disable direct initialization. |
| Wallet workflow | Listing publication signs in, uploads metadata, sends the wallet transaction, and shows its confirmation status. Admin verification sends a registry transaction with the verifier wallet. Escrow and rental pages read committed agreement state, show eligible actions, track wallet receipts, and expose payout withdrawals. Wallet and upload writes require explicit resubmission. |
| Release configuration | Render and Vercel configuration use the pnpm workspace lockfile, and GitHub Actions builds both packages and runs the contract suite. |

Local validation includes 19 contract tests, the backend and frontend builds, and a smoke run on an isolated MongoDB database and Hardhat chain. The smoke run exercised MongoDB-backed health, removal of unsigned ingestion, rejection of unauthenticated metadata writes, concurrent nonce submissions, development-mode upload, listing indexing, catch-up after restart, and separate log IDs for events in one transaction. The Pinata service, real browser wallet flow, cloud service ingress, and live Sepolia remain to be qualified.

## Production gates

- **Contract custody and funds.** The Sepolia script moves governance and arbitration to distinct wallets and checks the role handoff. Configure reviewed multisig custody before handling real funds and review timing, lease terms, pause authority, and dispute policy. Deeds record completed sales and do not transfer independently of the registry.
- **Scale and recovery.** Run one indexer per dedicated database. Batch writes use idempotency and a checkpoint rather than a cross-collection transaction, so a failed batch can temporarily expose partial results while it retries. Forks deeper than the configured confirmation window require a reviewed rebuild. Add indexer monitoring and verify the RPC provider can serve historical reads.
- **Frontend coverage.** Local builds and contract tests cover the supported paths. Complete the cloud wallet and testnet walkthrough before advertising the escrow and rental workflows.
- **Public data and abuse.** Listings and images use public IPFS. Limit the demo to synthetic data. Prove cloud proxy rate limiting and review upload quotas before expanding the allowed wallets.
- **Dependencies.** The registry audit reported 0 critical, 0 high, 18 moderate, and 5 low advisories across the workspace, including development tools. Run `pnpm audit` against the release lockfile and disposition remaining reports before production.
- **Independent review.** Obtain a smart contract audit and rehearse upgrades, role recovery, and the mainnet rollout. The repository declares MIT in package metadata. Confirm the distribution terms and add the applicable license text.
