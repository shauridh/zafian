#!/usr/bin/env bash
set -euo pipefail
# VERCEL=1 here just selects original static Vite build; the runtime is Sites Worker+D1.
VITE_POS_BACKEND=d1 VITE_SITES_AUTH=1 VERCEL=1 bun run build
node scripts/build-sites-worker.mjs
node --check dist/server/index.js
