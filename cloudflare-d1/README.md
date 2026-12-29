# Sabana POS: local Cloudflare D1 migration groundwork
Original repository: `67b0dc6e1c5366a7dbd7c3e27fd4a3af4f5c78b2`. User chose fresh empty DB, not importing questionable old rows. Supabase and original Vercel/Cloudflare config remain untouched. This is an explicit staging Worker + original frontend build mode, not a deployed backend or cutover.

## Design and limits
- The existing React/Android UI, normalized PosStore, row mappers, and nine-table logical row names are retained. Staging D1 stores those rows keyed by outlet/table/id. A repository plan captures existing row diff operations and submits one D1 batch. The first statement inserts unique idempotency key + expected outlet revision; the guard trigger aborts on stale revision or revoked owner. Projections roll back together. No client SQL. Repeat exact request yields same revision. A different replay conflicts.
- Owner credential is randomly generated 256-bit bearer, SHA-256 hash stored in D1, scoped to the outlet by server (no outlet chosen by client). No default credentials, seed users, signup endpoint, anonymous writes, CORS bypass, or real merchant payments. A trusted admin creates owner/outlet only through local/operator-controlled provisioning. Token rotation/revocation, rate limiting, production login/session UX and audit identity still required. Never include a token in the APK, build variables, Git, query string, log, or shared artifact. `node cloudflare-d1/enroll-owner.mjs --new-empty-outlet` is an operator-only interactive generator: take the private code directly to the authorized owner, apply only generated hash SQL to verified staging. No enrolment executed as part of this work.
- `src/lib/repo/d1-driver.ts` is selected only in `VITE_POS_BACKEND=d1` builds. Credentials in closure only; it stores the exact pending commit in device IndexedDB before sending, retries without a new request ID, and resolves pending replay before opening the UI after restart. True offline sales are not allowed: no final receipt before successful server acknowledgement. Explicit revision conflict recovery screen, server receipt number uniqueness, deeper business validation, role/operator audit and stock correction policy are still production gates.
- Worker validates ownership, table allowlist, row ID, request size, and immutable sale fields and stock movement. It does NOT yet recompute all business rules server-side; owner-controlled staging only. Financial deletion and direct stock/ingredient history removal blocked; stock/void corrections need append-only UI integration. Existing UI restore can be destructive, so must be disconnected or explicitly guarded before use. This staging schema is not a finished production substitute for Postgres constraints/RLS.
- Existing new sale items now include immutable per-unit recipe/cost basis inside their original JSON, no Supabase migration needed for that additive field. Legacy absent snapshots stay absent, report warns estimates from current catalog rather than historical fact. New empty outlet no legacy rows. Previous Supabase is untouched.
- Existing origin's IndexedDB and auth state will not automatically follow new origin; Android hardcoded web host and printer bridge handled separately. Keep same signing key/package ID, no silent data transfer. No API keys in APK.
- Free D1 maximum DB size 500 MB, account storage 5 GB; request/read/write quotas also apply. This bounded staging API rejects >512KiB commit / >400KB per row / >500 operations / >8000 rows snapshot. Large docs/images and accumulated history need pagination/row-level normalization and asset strategy before production. Measure actual D1 consumption; no automatic plan upgrade. Daily free quota errors return unavailable; no false success.

## Verified local commands
Use the original CI Bun `1.3.14` (`bun install --frozen-lockfile`), no lockfile changes. Node 24+ provides native SQLite.
```sh
node --test cloudflare-d1/local.test.mjs    # actual SQLite, Worker HTTP seam
node cloudflare-d1/workerd-smoke.mjs        # actual local Miniflare/workerd D1 binding
node cloudflare-d1/driver-e2e.mjs           # original app mapper + outbox/restart + real local D1
VITE_POS_BACKEND=d1 VERCEL=1 bun run build  # static SPA in dist/client, no Supabase fallback
bun run scripts/snapshot-cost-check.ts
bun run typecheck
bun run check:domain
bun run check:storage
bun run check:repo
bun run check:sql
bun run check:runtime
```
`wrangler.d1.local.jsonc` has an inert placeholder DB ID, public worker/preview URLs off. To apply local migration on an authorized development machine only:
```sh
WRANGLER_SEND_METRICS=false bunx wrangler d1 migrations apply sabana-local-staging --local --config wrangler.d1.local.jsonc
```
Do not use `--remote`. The actual D1 smoke and adapter E2E use ephemeral local bindings (no account or cloud credentials) and synthetic owner, menu, shift and cash fixtures only. No real data. For real operation, user must authorize an actual Cloudflare account/database and select a verified owner-login approach. Create staging separately and verify all assertions before filling config with an actual DB UUID; production remains gated.

## Next cuts
1. Finish server-side domain constraints, explicit reconciliation, unique receipt number per outlet, audited corrections, inventory/opname and shift integrity. The restart replay and storage failure checks pass; test actual Android/browser process-kill, quota and failed payment scenarios before real operations.
2. Review owner onboarding, rate limiting, token lifecycle and revision conflict recovery screen. Existing D1 mode never silently falls back or mixes origins.
3. Staging config routes the built SPA + API same-origin. Verify security headers, 360px UI, desktop and Android native thermal printer on hardware. Service worker excludes API URLs.
4. Fresh database with empty owner, verify CRUD and zero opening sales; keep old Supabase untouched. Export backups if user later requests. Cutover only after full local/staging checks, authenticated endpoint review, explicit approval and rollback plan.

Cloudflare references: [D1 API batch transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
