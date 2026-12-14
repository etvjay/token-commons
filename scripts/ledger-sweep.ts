/**
 * Settlement sweep (#68) — `npm run ledger:sweep`.
 *
 * For every Take that holds deposits, drive the ledger's two transitions on a clock:
 *
 *   - open a `pending` settlement once its horizon has passed and no settlement exists;
 *   - settle it once `settles_at` has passed and it is still `pending`, re-reading the
 *     verdict at that instant, so a verdict corrected inside the 72h dispute window
 *     settles on the final reading and `opened_on_outcome` keeps the original.
 *
 * All of the arithmetic — the cutoff, the dispute window, the pro-rata split, the 20%
 * rake and the `status = 'pending'` guard — stays in `lib/pool-ledger.ts`. This script
 * only decides when to call it and prints what happened.
 *
 * Idempotent: a second identical run in the same minute writes nothing and prints
 * "no changes". Nothing here touches a chain, a wallet or a signing helper.
 *
 * Skips, loudly, with exit 0, when `DATABASE_URL` is absent — this step reads a stored
 * verdict and writes numbers into a row, so a database is all it needs.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool } from "../lib/db";
import { sweepEnvGate, sweepSettlements } from "../lib/ledger-sweep";
const usd = (amount: string | null): string => {
  if (amount === null) return "—";
  const value = Number(amount);
  return Number.isFinite(value) ? `$${value.toFixed(2)}` : `$${amount}`;
};

async function main(): Promise<number> {
  console.log("# Settlement sweep — notional pools");
  console.log("");

  const gate = sweepEnvGate(process.env);
  if (!gate.ready) {
    console.log("## SKIPPED — no settlement was opened or settled");
    console.log("");
    for (const m of gate.missing) {
      console.log(`- ${m.name} is not set: ${m.why}.`);
    }
    console.log("");
    console.log("This step runs only when the repository secret DATABASE_URL is configured");
    console.log("(README → Scheduled jobs). Exiting 0: a missing secret is a skip to report.");
    return 0;
  }

  const report = await sweepSettlements();

  console.log(`Ran at ${report.ranAt}.`);
  console.log("");
  console.log(
    `${report.scanned} Take(s) hold deposits · ${report.opened.length} opened · ` +
      `${report.closed.length} closed · ${report.waiting.length} waiting · ` +
      `${report.skipped.length} skipped · changes ${report.changes}`,
  );
  console.log("");

  for (const opened of report.opened) {
    console.log(
      `  opened   ${opened.takeId}  verdict ${opened.outcome}  side ${opened.winningSide ?? "—"}  ` +
        `settles ${opened.settlesAt}`,
    );
  }
  for (const closed of report.closed) {
    const flip = closed.openedOnOutcome === closed.outcome ? "" : ` (opened on ${closed.openedOnOutcome})`;
    console.log(
      `  ${closed.status.padEnd(8)} ${closed.takeId}  verdict ${closed.outcome}${flip}  ` +
        `swept ${usd(closed.swept)}  rake ${usd(closed.rake)}${closed.reason ? `  reason ${closed.reason}` : ""}`,
    );
  }
  for (const waiting of report.waiting) {
    console.log(`  waiting  ${waiting.takeId}  dispute window open until ${waiting.settlesAt}`);
  }
  for (const skipped of report.skipped) {
    console.log(`  skipped  ${skipped.takeId}  ${skipped.reason}: ${skipped.detail}`);
  }

  if (report.opened.length + report.closed.length > 0) {
    console.log("");
  }

  if (report.changes === 0) {
    console.log("No changes: nothing needed opening or settling. A repeat run writes nothing.");
  } else {
    if (report.closed.length > 0) {
      const swept = report.closed.reduce((sum, c) => sum + Number(c.swept ?? 0), 0);
      const rake = report.closed.reduce((sum, c) => sum + Number(c.rake ?? 0), 0);
      console.log(
        `Totals across this run: swept ${usd(String(swept))}, raked ${usd(String(rake))}. ` +
          "Notional: a payout is a number in a row, never a transfer.",
      );
    }
  }

  return 0;
}

main()
  .then(async (code) => {
    await closePool();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(`ledger:sweep failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    try {
      await closePool();
    } catch {
      // The pool may never have opened; nothing to close.
    }
    process.exit(1);
  });
