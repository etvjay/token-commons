import type { LandingSettlement } from "@/lib/landing";
import { NOTIONAL_LABEL } from "@/lib/pool-view";

/**
 * The settlement ledger: one posted entry, debits and credits against the pot.
 *
 * Every amount on this surface is a notional one, so the sentence that says so
 * is part of the component rather than the page around it, so a caller cannot
 * print a pot without the reader being told no funds are held or transferred.
 *
 * When the figures are an illustration of the policy rather than a settlement
 * that happened, the tag says so. The entry total is the sum of the postings the
 * ledger computed, so "sums to zero" is a read, not a claim in prose.
 */
export function SettlementLedger({ settlement }: { settlement: LandingSettlement }) {
  return (
    <div className="cj-ledger">
      <div className="cj-lh">
        <span className="cj-k">
          {settlement.kind === "recorded" ? "the latest recorded settlement" : "one settlement, posted"}
        </span>
        <span className="cj-tag">{settlement.kind === "recorded" ? "recorded" : "illustration"}</span>
      </div>
      {settlement.rows.map((row) => (
        <div className={`cj-lr${row.label === "entry total" ? " cj-tot" : ""}`} key={row.label}>
          <span className="cj-a">
            <b>{row.label}</b>
            <span>{row.sub}</span>
          </span>
          <span className="cj-v">{row.value}</span>
        </div>
      ))}
      <div className="cj-lf">{NOTIONAL_LABEL}</div>
    </div>
  );
}
