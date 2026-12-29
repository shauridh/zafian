# Zafian · Sabana POS private staging
This isolated source copy preserves the original Sabana React design/domain. Build mode uses hosted Sites authentication and a fresh D1 outlet per trusted, stable signed-in visitor ID. No Supabase, original Vercel deployment or production data is accessed. The user explicitly selected staging first; use only sample transactions. No real payment provider is connected. QRIS is a manual merchant-confirmed record; do not actually send/receive money during testing.

- Identity trust applies **only** under private ChatGPT Sites dispatch. Do not deploy `sites-auth.mjs` or generated Worker directly to public/ordinary Cloudflare Workers. The standalone project retains its own secret owner code authentication. Private Site must be owner-only; no service access or public audience. Missing dispatch user ID rejects requests (including assets), and Authorization headers do not grant access. Identity is hashed to outlet/owner identifiers; per-user records scoped server-side. The user signs in through Sites, not through an exposed setup endpoint. First authenticated API call creates an outlet. An authenticated GET /api/d1/repo seeds it once with fictional DATA DUMMY records only if business-empty. The previous initialized-empty outlet can be seeded while preserving settings byte-for-byte. Any existing master, shift, transaction, stock or nonempty document row blocks automatic seed. No auth token is embedded or stored in client.
- D1 schema migration is `drizzle/0000_sabana.sql`, 10 complete schema-only SQL statements including triggers and uniqueness indexes, split by `--> statement-breakpoint`. No seed rows, secrets, credentials or real data in migrations. The runtime seed is exclusively in the private Sites adapter with atomic revision + emptiness guard and immutable sites-demo-v1 commit marker. No seed endpoint accepts browser payloads. Provider applies schema using configured binding `DB`.
- Existing app feature and UI work maintained; cloud correction counts a fresh physical stocktake and appends history; historical rows protected. Restore overwrite is disabled for D1. Backup export remains available. No receipt before durable settlement acknowledgement, void requires explicit stock return and manual refund confirmation where applicable.
- Durable outbox stores uncertain commits in IndexedDB keyed by outlet, not credentials; exact request ID/payload replay before app opens. Deterministically rejected attempts retained separately, never silently accepted. Cloud revision conflict requires user reconcile/reload. Browser origin storage isolation applies. No fully offline cloud sales. Do not use real financial data until audited production reconciliation, quotas/data retention, browser/Android/printer hardware and security checks pass.
- Worker embeds all JS/CSS/icons/images and service worker; no separate cloud asset binding required. `dist/server/index.js` exports default {fetch}; `dist/.openai/hosting.json` and `dist/drizzle` copied from source. Original static SPA also generated as build intermediate. API responses no-store; service worker excludes /api/ from cache.
- Local testing of trusted dispatch header represents simulation only; verify actual Site private access and response after deployment. No account or provider credentials in source or bundle.

## Reproduce with pinned CI Bun
```
bun install --frozen-lockfile
bun run typecheck
bash scripts/build-staging.sh
node --test cloudflare-d1/local.test.mjs
node cloudflare-d1/workerd-smoke.mjs
node cloudflare-d1/driver-e2e.mjs
node cloudflare-d1/sites-smoke.mjs
```
Use source helper for package/deploy only in the owning Dot, with correct project ID and access. No direct `wrangler deploy` for this hosted identity mode.

## Demo walkthrough (fixed fixture checked independently)
- 11 pictured menu products in 4 categories, 14 raw ingredients, 14 business days, 56 historical completed sample receipts, one current shift open. 9 cash movements, 5 operating expenses, 15 purchases and 2 physical counts. One held order (Rp20.000) and zero-DP QRIS pre-order draft (Rp36.000) are not collected money or sales.
- POS-1: Paket Dada Nasi Rp22.000 + Kentang Rp12.000 = Rp34.000, simulated QRIS only, no real bank transfer. Dada HPP Rp10.090 + Kentang HPP Rp2.544 = Rp12.634; gross margin in currency Rp21.366.
- 30-day sample summary: sales Rp1.805.000, cash Rp1.175.000, QRIS Rp630.000; HPP Rp786.788; gross profit Rp1.018.212 before operating overhead. Expenses Rp110.000, stock count value adjustment Rp1.760, computed net Rp906.452. No overdue/real bank balances.
- Tepung bumbu starts at 3.000g, theoretical recipe consumption 2.275g, book 725g, physical count 695g, variance -30g, loss Rp960. On hand 695g. Fixed 7-day snapshot tested: forecast use 1.130g, suggested one 1kg pack under minimum stock policy. Forecast changes relative to actual clock and subsequent transactions; not actual demand.
- This is fictional staging data. If the outlet already contains business records, automatic seed does nothing and cannot overwrite them. No reset button, no destructive deletion, and no repeated seed once marker exists.
- Test evidence: `cloudflare-d1/DEMO-FIXTURE-RESULTS.txt`, `SITES-SMOKE-RESULTS.txt`. The compiled Worker actually runs locally in Workerd/Miniflare with ephemeral D1; no live account/provider deployment by this build.

## Recovery if the cashier still appears empty (demo-seed-v2)
An outlet that only has an empty shift or settings/activity audit did not satisfy the original pristine-data guard. The staging screen now offers **Isi data contoh** when no menu appears (or if boot fails). The same authenticated owner can read `GET /api/d1/demo-status` for scoped counts and status; `POST /api/d1/demo-seed` is server-generated only, no client dataset accepted.

- `empty`: first-load auto seed or explicit action.
- `setup_only`: explicit action adds demo history before the earliest existing shift, leaves every existing shift and setting intact, preserves previous audit entries, and appends sample audit. Any existing open shift remains the ONLY active shift. No sale is assigned to the user's existing shift.
- `has_data`: any real master/financial/stock/other document entries prevent seed; no delete or reset.
- `already_seeded`: never reseed; reload fresh server state. No duplicate due immutable seed commit and revision/emptiness guard.

The PWA requests uncached service worker updates, network-first navigation and never caches /api/; reload after deploying the new version if the old shell is still open. Sample-only warning continues on screen and receipts.
