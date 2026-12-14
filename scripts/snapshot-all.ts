/**
 * Scheduled market snapshots (#63) — `npm run snapshot:all`.
 *
 * Writes one `market_snapshots` row per registered token for the current UTC hour, so a
 * Take on a metric with no published history series (`market_cap_rank`, `fdv_usd`,
 * `circulating_supply`, `high_24h_usd`) can settle from a capture taken at its horizon
 * instead of from whichever page view happened to be nearby.
 *
 * Idempotent per UTC hour: the row id is derived from the token and the hour, so a second
 * run inside the same hour writes nothing and says so. Running it twice is expected, not
 * a mistake — the hourly job may retry, and a person may run it by hand to check.
 *
 * Skips, loudly, with exit 0, when `DATABASE_URL` or `COINGECKO_API_KEY` is absent: a
 * scheduled job that fails every hour for lack of a secret is a job people learn to
 * ignore. See README → Scheduled jobs for the secrets that enable it.
 *
 * Nothing here touches a chain, a wallet or a signing helper.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool } from "../lib/db";
import { captureHourlySnapshots, snapshotEnvGate, utcHourBucket } from "../lib/snapshots";

async function main(): Promise<number> {
  console.log("# Scheduled market snapshots");
  console.log("");

  const gate = snapshotEnvGate(process.env);
  if (!gate.ready) {
    console.log("## SKIPPED — no snapshot was taken");
    console.log("");
    for (const m of gate.missing) {
      console.log(`- ${m.name} is not set: ${m.why}.`);
    }
    console.log("");
    console.log("This step runs only when the repository secrets DATABASE_URL and");
    console.log("COINGECKO_API_KEY are configured (README → Scheduled jobs).");
    console.log("Exiting 0: a missing secret is a skip to report, never a red job.");
    return 0;
  }

  const hour = utcHourBucket(Date.now());
  const report = await captureHourlySnapshots();

  console.log(`UTC hour ${hour} · one row per token, at most once per hour.`);
  console.log("");
  console.log(
    `${report.attempted} token(s) with a CoinGecko id · ${report.written} written · ` +
      `${report.unchanged} already captured this hour · ${report.failed.length} failed`,
  );
  console.log("");

  if (report.captures.length > 0) {
    for (const line of report.captures) {
      const state = line.written ? "written " : "unchanged";
      console.log(`  ${state}  ${line.symbol.padEnd(6)} ${line.snapshotId}`);
    }
    console.log("");
  }

  if (report.noProviderId.length > 0) {
    console.log(
      `Skipped ${report.noProviderId.length} token(s) with no CoinGecko id: ` +
        report.noProviderId.map((t) => t.symbol).join(", "),
    );
    console.log("");
  }

  for (const failure of report.failed) {
    console.log(`  FAILED   ${failure.symbol.padEnd(6)} ${failure.coingeckoId}: ${failure.error}`);
  }

  if (report.failed.length > 0) {
    console.log("");
    console.log(
      `${report.failed.length} of ${report.attempted} token(s) could not be captured; ` +
        `${report.written + report.unchanged} did.`,
    );
  }

  // A run that captured nothing at all while having tokens to capture is a real failure
  // and should be visible. A run where nothing needed writing is the idempotent case.
  if (report.attempted > 0 && report.written + report.unchanged === 0) {
    console.log("");
    console.log("Every capture failed: no snapshot for this hour exists.");
    return 1;
  }
  if (report.written === 0 && report.unchanged > 0) {
    console.log("");
    console.log("Nothing to write: this UTC hour is already captured. A repeat run changes nothing.");
  }
  return 0;
}

main()
  .then(async (code) => {
    await closePool();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(`snapshot:all failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    try {
      await closePool();
    } catch {
      // The pool may never have opened; nothing to close.
    }
    process.exit(1);
  });
