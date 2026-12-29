# Zafian V10 operational reliability exercise (synthetic only)

Base owner-private source exact commit 1697c0e8081acb6dcac97184251e1402c89cc205. No live Site D1 read/write, no actual merchant QRIS transaction, no physical receipt or printer, no actual master export/source token. All tests use generated synthetic master in ephemeral local Workerd or JSDOM. The private live data and existing migrations remain unchanged.

## Known-answer master/shift exercise
- Open 100 test usage units for three synthetic ingredients (chicken pieces, rice portions, spice grams), master-only UJI adjustments, no expense/journal.
- Complete BOM menu Rp20,000: 1 chicken × Rp6,000 + 2 rice × Rp1,000 + 5 spice × Rp25 = HPP Rp8,125 per menu.
- Cash two menus Rp40,000; cash received Rp50,000, change Rp10,000. Synthetic lost D1 acknowledgment after commit; exact requestID/body replay returns same revision, one transaction, no print before acknowledgment.
- Unconfirmed QRIS request rejected by server; manual merchant verification note and exact Rp20,000 accepted for one menu. No bank/QRIS integration.
- Completed sales Rp60,000; HPP Rp24,375; gross Rp35,625 before overhead. Net cash sales Rp40,000, QRIS Rp20,000, expected shift cash Rp140,000 including Rp100,000 float. Stock balances 97 chicken / 94 rice / 85 spice; exactly 3 opening movements, usage calculated from immutable sale-time BOM. No demo mutation.
- After committed cash sale, partial printer write simulated. After QRIS, lost native acknowledgment simulated with only the test's 30s timeout shortened; late success ignored. Malformed native callback rejected. User-explicit reprint of POS-2 includes SALINAN - CETAK ULANG with same transaction number. Rapid overlapping print blocked, no fallback or auto retry. Exact local D1 snapshot/revision unchanged after every print action; no extra sale/stock/HPP/shift movement.
- Actual App JSDOM regression proves auto-print only after durable sale, blocked dialog shown, historical reprint partial failure and explicit retry same POS number/no second sale, and no physical-print success claim.

## Narrow reliability fixes
Legacy native callback now requires explicit ok:true, timeout describes uncertainty. Print transport serialized per JS session, never auto-retries or falls back on partial/unknown failure; system popup blocked/errors are reported. Auto/manual receipt status distinguishes submitted bytes/dialog from physical output. Receipt detail shows Cetak ulang, SALINAN print marker, same immutable saved transaction; no write operation or sale retry triggered by print. In-session status is per receipt, not a durable printer spooler or physical status ledger. If another sale is durably recorded while printing is busy, tell the user that its receipt remains available for explicit review/reprint, never silently queue or resend.

Native Android independent source review found original bridge could resend whole payload after partial writes; separately hardened source/tests are not an installed APK and current private Sites identity flow remains a native wrapper release gate. Actual Bluetooth pairing, paper output, disconnect/partial physical writes and Android hardware must still be tested on the user's printer. Do not claim physical success from a transport acknowledgment.

## Reproduce
Run node cloudflare-d1/operational-reliability-smoke.mjs (local source bundle) or SABANA_COMPILED=1 node cloudflare-d1/operational-reliability-smoke.mjs after locally building the Site Worker. No credentials or live requests. Existing runtime check exercises the real saved-transaction receipt detail via JSDOM. All financial/stock calculations use synthetic inputs above.
