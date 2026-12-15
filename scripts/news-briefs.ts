/**
 * Provider news to matched items to a cited brief: `npm run news:briefs`.
 *
 * One run does four things, in this order, and each is idempotent on its own:
 *
 *   1. read the provider's global news feed and store every item it has not
 *      seen (keyed by the provider's id, or a hash of the URL);
 *   2. match stored items to our tokens with the fixed entity map, recording
 *      the term and the field that fired;
 *   3. for each token with a match inside its window, ask the model for a brief
 *      and publish it only if every sentence cites an item it was given;
 *   4. record the run, including the runs that wrote nothing and why.
 *
 * The hourly workflow calls this beside the snapshots. Missing secrets are a
 * skip with the reason printed, exit 0, the same as `snapshot:all`: a job that
 * goes red every hour for lack of a secret is a job people stop reading.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool } from "../lib/db";
import {
  briefModelEnvGate,
  defaultNewsBriefDeps,
  newsIngestEnvGate,
  resolveBriefGenerator,
  runNewsBriefs,
  type NewsBriefRunReport,
} from "../lib/news-briefs";

function printReport(report: NewsBriefRunReport): void {
  console.log(`Run ${report.status} · ${report.startedAt} to ${report.finishedAt}`);
  console.log("");
  console.log(
    `${report.itemsFetched} item(s) read · ${report.itemsNew} new · ${report.matchesNew} new token match(es) · ` +
      `${report.briefsPublished} brief(s) published · ${report.briefsRefused} refused`,
  );
  console.log("");

  for (const outcome of report.outcomes) {
    const state = outcome.status.padEnd(11);
    const detail = outcome.status === "published" ? `cites ${outcome.citedIds.join(", ")}` : (outcome.reason ?? "");
    console.log(`  ${state} ${outcome.symbol.padEnd(7)} ${detail}`);
    if (outcome.status === "published" && outcome.body) {
      console.log(`              ${outcome.body}`);
    }
  }

  if (report.note) {
    console.log("");
    console.log(report.note);
  }
}

async function main(): Promise<number> {
  console.log("# News briefs");
  console.log("");

  const ingestGate = newsIngestEnvGate(process.env);
  if (!ingestGate.ready) {
    console.log("## SKIPPED: no news item was read and no brief was written");
    console.log("");
    for (const m of ingestGate.missing) {
      console.log(`- ${m.name} is not set: ${m.why}.`);
    }
    console.log("");
    console.log("Exiting 0: a missing secret is a skip to report, never a red job.");
    return 0;
  }

  const modelGate = briefModelEnvGate(process.env);
  if (!modelGate.ready) {
    console.log("## MODEL SKIPPED: items are still stored and matched, no brief is written");
    console.log("");
    for (const m of modelGate.missing) {
      console.log(`- ${m.name} is not set: ${m.why}.`);
    }
    console.log("");
  }

  const generator = resolveBriefGenerator(process.env);
  const report = await runNewsBriefs({
    ...defaultNewsBriefDeps,
    generate: generator?.generate ?? null,
    modelLabel: generator?.label ?? null,
  });

  printReport(report);
  await closePool();
  return 0;
}

main().catch((err) => {
  console.error(`news briefs failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
