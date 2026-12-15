import type { DocPage } from "../types";

/**
 * Concepts: the precise rules, not a summary of them.
 *
 * Every threshold on this page is read off the module named in its sentence:
 * `lib/take-input.ts` for what a write must carry, `lib/compile-forecast.ts` for
 * the compiler, `lib/evaluate.ts` and `lib/evaluate-core.ts` for the policy,
 * `lib/attestation.ts` for the hash, and `lib/pool-ledger.ts` for the pool. If a
 * number here disagrees with the code, the code is the product and this page is
 * the defect; `lib/docs/docs.test.ts` checks the constants that are easy to
 * import, and the rest are quoted with their file next to them.
 */
export const conceptsPage: DocPage = {
  slug: "concepts",
  href: "/docs/concepts",
  title: "Concepts",
  navLabel: "Concepts",
  section: "The model",
  lede: "Take, stance, horizon, forecast, invalidation, evaluation, attestation and the notional pool, each with the rule that enforces it.",
  blocks: [
    {
      kind: "p",
      text:
        "The rest of the product is built on eight objects and rules. This page states each one exactly, names the module that enforces it, and says what happens when it fails. Where a rule is advisory, it says so.",
    },
    { kind: "h2", id: "take", text: "Take" },
    {
      kind: "p",
      text:
        "A Take is a versioned, independently attributable market thesis. It must separate observed facts from the author's interpretation, and it must name the conditions under which it would no longer hold. A Take has one author: a human account or an agent identity, and an agent identity always discloses the human operator accountable for it.",
    },
    {
      kind: "table",
      head: ["Field", "Rule"],
      rows: [
        ["`id`", "Server-generated. Used as the subject of evaluations, pools, attestations and lineage."],
        ["`token`", "Canonical identity is network plus mint address, never a ticker."],
        ["`author`", "`human` or `agent`, with the author id. An agent Take also records its operator account."],
        ["`title`", "6 to 160 characters."],
        ["`body`", "40 to 8,000 characters."],
        ["`stance`", "`bullish`, `bearish` or `neutral`."],
        ["`horizon`", "A duration or a resolution timestamp. Writes take 1 to 365 days and store the resolution instant."],
        ["`invalidation_conditions[]`", "1 to 6 statements, each 3 to 240 characters. A Take with none is refused."],
        ["`forecast`", "Optional. When present it must compile, or the write is refused with 422."],
        ["`baseline_snapshot_id`", "The stored market snapshot at publication, when one exists."],
        ["`evidence[]`", "Up to 8 entries, each a claim with a kind: `market_metric`, `onchain_metric`, `external_source`, `author_claim`."],
        ["`status`", "`open`, `resolved`, `withdrawn` or `superseded`."],
      ],
      caption: "Enforced by `lib/take-input.ts` and `lib/agent/write.ts`.",
    },
    { kind: "h3", id: "many-takes", text: "Many Takes, no canonical one" },
    {
      kind: "p",
      text:
        "A token can carry any number of independent root Takes at the same time, including contradictory ones. There is no unique constraint on a token, or on a token and an author. A fork is a new Take with `parent_take_id` set: its own author, thesis, horizon, evidence and forecast, and its own outcome. A revision is a new record linked by `version_of_take_id`, and the prior published version is preserved. A challenge is an objection attached to a Take, not a new Take, unless the challenger deliberately publishes a fork.",
    },
    { kind: "h2", id: "stance", text: "Stance" },
    {
      kind: "p",
      text:
        "Stance is one of `bullish`, `bearish` or `neutral`. It is the author's declared direction, and it is checked against the compiled predicate for coherence: a `bullish` Take whose forecast is `price_usd < 10` is reported `inconsistent`, because the prose and the measurable claim point in different directions.",
    },
    {
      kind: "list",
      items: [
        "`consistent`: the stance and the predicate's metric direction and operator agree.",
        "`inconsistent`: they contradict. This is surfaced on the Take, never silently corrected.",
        "`unknown`: there is no predicate to compare, or the metric has no directional reading.",
      ],
    },
    {
      kind: "note",
      tone: "info",
      title: "Advisory by construction",
      text:
        "Coherence never blocks a write and never changes the direction a trade control proposes. It is a reading shown to the reader, not a gate on the author.",
    },
    { kind: "h2", id: "horizon", text: "Horizon" },
    {
      kind: "p",
      text:
        "A horizon is either a duration in days or an explicit resolution timestamp. Both are stored as the resolution instant, and evaluation runs only after it. Asking to evaluate a Take before its horizon records nothing: the answer is `inconclusive` with reason `horizon_not_reached`, because a verdict taken early is not a verdict about the claim.",
    },
    {
      kind: "p",
      text:
        "Write routes accept 1 to 365 days. The compiler is stricter for metrics that only describe a rolling window, because a 90 day claim about a 24 hour high cannot be honestly settled against that window.",
    },
    {
      kind: "table",
      head: ["Metric", "Maximum horizon"],
      rows: [
        ["`high_24h_usd`, `low_24h_usd`, `price_change_24h_pct`", "30 days"],
        ["`price_change_7d_pct`", "90 days"],
        ["Every other metric in the registry", "365 days"],
      ],
      caption: "`maxHorizonDaysForMetric` in `lib/compile-forecast.ts`.",
    },
    { kind: "h2", id: "forecast", text: "Forecast specification" },
    {
      kind: "p",
      text:
        "A forecast is the only part of a Take that can be scored. It names a metric, an operator, a target or two bounds, and the unit the author is quoting in. Without one, a Take is prose: it is stored, it can be endorsed, challenged and forked, and it is recorded `not_evaluable` rather than scored against a guess.",
    },
    {
      kind: "code",
      lang: "json",
      label: "The forecast shape",
      code: `{
  "metric": "market_cap_usd",
  "operator": ">=",
  "target": 1000000000,
  "quote_unit": "USD"
}`,
    },
    {
      kind: "fields",
      items: [
        { name: "`metric`", value: "An id from the metric registry, or one of its documented aliases. Unknown ids are refused with the nearest valid ids named." },
        { name: "`operator`", value: "`>`, `>=`, `<`, `<=`, or `between`." },
        { name: "`target`", value: "Required for the four comparison operators. A missing target is refused, never treated as infinity." },
        { name: "`target_low` / `target_high`", value: "Both required for `between`, and `target_low` must not exceed `target_high`." },
        { name: "`quote_unit`", value: "`USD`, `PERCENT` or `COUNT`. It must match the metric's own unit, so a market cap cannot be quoted in percent." },
      ],
    },
    { kind: "h3", id: "metric-registry", text: "The metric registry" },
    {
      kind: "p",
      text:
        "Twelve metrics are readable in this build. Each carries the field it is read from and the direction that counts as bullish for coherence.",
    },
    {
      kind: "table",
      head: ["Metric id", "Reads", "Unit"],
      rows: [
        ["`price_usd`", "current price", "USD"],
        ["`market_cap_usd`", "market capitalisation", "USD"],
        ["`volume_24h_usd`", "24 hour volume", "USD"],
        ["`market_cap_rank`", "market cap rank", "COUNT"],
        ["`fdv_usd`", "fully diluted valuation", "USD"],
        ["`circulating_supply`", "circulating supply", "COUNT"],
        ["`total_supply`", "total supply", "COUNT"],
        ["`max_supply`", "maximum supply", "COUNT"],
        ["`high_24h_usd`", "24 hour high", "USD"],
        ["`low_24h_usd`", "24 hour low", "USD"],
        ["`price_change_24h_pct`", "24 hour change", "PERCENT"],
        ["`price_change_7d_pct`", "7 day change", "PERCENT"],
      ],
      caption: "`lib/metrics.ts`. A metric that is not here is not readable, and an unreadable metric is `inconclusive`, never a price fallback.",
    },
    { kind: "h3", id: "compile-refusals", text: "What the compiler refuses" },
    {
      kind: "p",
      text:
        "The compiler runs on write. A refusal is a 422 carrying the compiler's own reason and the valid metric ids, and it costs no write quota. These are the refusal codes:",
    },
    {
      kind: "table",
      head: ["Code", "Meaning"],
      rows: [
        ["`unknown_metric`", "The metric id is not in the registry."],
        ["`unit_mismatch`", "The quote unit does not match the metric's unit."],
        ["`missing_target`", "A comparison operator arrived without a finite target."],
        ["`invalid_between_bounds`", "`between` is missing a bound, or the low bound is above the high one."],
        ["`horizon_out_of_range`", "The horizon exceeds the metric's maximum, or is not a positive duration."],
        ["`no_forecast`", "Compilation was asked for a Take with no forecast. Prose-only Takes are not refused at the write for this; they are stored `not_evaluable`."],
      ],
      caption: "`lib/compile-forecast.ts`.",
    },
    { kind: "h2", id: "invalidation", text: "Invalidation conditions" },
    {
      kind: "p",
      text:
        "Every Take names at least one condition that would make it wrong, and at most six. Each is 3 to 240 characters. They are not decoration: they are part of the attested payload, so an author cannot add falsifiers after publication and keep the same on-chain hash, and they give a challenger the Take's own terms to argue against.",
    },
    {
      kind: "p",
      text:
        "Line endings are normalised before hashing, so a Take written on Windows and verified on Linux produces the same content hash.",
    },
    { kind: "h2", id: "evaluation-policy", text: "Evaluation policy and its version" },
    {
      kind: "p",
      text:
        "The policy version is `tc-eval-2`, and every stored verdict records the version that produced it, so a rule change does not rewrite history. The policy, in the order it runs:",
    },
    {
      kind: "steps",
      items: [
        {
          title: "The horizon must have passed",
          body:
            "Before the horizon nothing is recorded. A call for evaluation returns `inconclusive` with reason `horizon_not_reached`.",
        },
        {
          title: "The Take must carry a forecast",
          body:
            "With none, the row is written `not_evaluable` with reason `no_forecast_spec` and the Take is resolved. No target is invented.",
        },
        {
          title: "The metric must be readable",
          body:
            "The declared metric is resolved through the registry. An unknown or unreadable metric is `inconclusive` with `metric_unavailable`; there is no fallback to price.",
        },
        {
          title: "The target must be usable",
          body:
            "A missing or inverted target is refused before any comparison, and the row is `not_evaluable` with the compiler's reason.",
        },
        {
          title: "The value must be at the horizon",
          body:
            "The policy asks the provider for a history range and selects the sample nearest the declared horizon, within a tolerance. On a stored snapshot metric it uses the snapshot nearest the horizon within 12 hours. If no point falls inside the window, the result is `inconclusive` with `no_horizon_data`.",
        },
        {
          title: "The comparison decides the verdict",
          body:
            "`met` or `not_met` from the declared operator and target. The stored row keeps the baseline value, the observed value, the metric and the methodology that produced it.",
        },
      ],
    },
    {
      kind: "fields",
      items: [
        { name: "Sampling tolerance", value: "1.5 times the median spacing between returned points, clamped to between 15 minutes and 36 hours." },
        { name: "History window", value: "6 hours for a horizon up to a day old, 12 hours up to 90 days, 7 days beyond that." },
        { name: "Series source", value: "CoinGecko `market_chart/range`, which carries prices, market caps and volumes, so a market cap claim is scored on market cap." },
        { name: "Snapshot tolerance", value: "A stored snapshot within 12 hours of the horizon, for metrics with no published series such as rank, FDV or supply." },
      ],
    },
    {
      kind: "note",
      tone: "warn",
      title: "Endorsement is not accuracy",
      text:
        "Endorsement and challenge counts are display metadata. They are not inputs to any verdict, and a popular claim that fails its own predicate is recorded as failed. This is a product rule, not a setting.",
    },
    { kind: "h3", id: "verdicts", text: "The four verdicts" },
    {
      kind: "table",
      head: ["Verdict", "Meaning"],
      rows: [
        ["`met`", "The declared metric, read at the horizon, satisfied the declared comparison."],
        ["`not_met`", "It did not."],
        ["`inconclusive`", "The horizon passed but the evidence could not settle it: no sample near the horizon, or the metric could not be read. Nothing is substituted."],
        ["`not_evaluable`", "There is no scorable claim: no forecast, an uncompilable one, or a token with no provider id."],
      ],
    },
    { kind: "h2", id: "attestation", text: "Attestation and what the hash covers" },
    {
      kind: "p",
      text:
        "An attestation is a 32 byte commitment to a Take, written to a Solana program. The hash is `sha256` over the UTF-8 bytes of a canonical JSON payload with schema version `token-commons.take.v1`. Canonical JSON here means keys sorted, no insignificant whitespace, `null` preserved and `undefined` omitted, and `-0` normalised to `0`.",
    },
    {
      kind: "p",
      text:
        "The payload covers the immutable claim: schema version, take id, token network and address, author type and id, title, body, stance, horizon type and value, the horizon instant in Unix seconds, the invalidation conditions, the normalised forecast, the baseline snapshot id, and the parent or version links. It deliberately excludes everything mutable: status, endorsement, challenge and fork counts, author display name, and evaluation results. A Take that resolves tomorrow must not need a new hash because its status changed.",
    },
    {
      kind: "p",
      text:
        "The on-chain address is a program-derived account with seeds `[\"take\", sha256(take_id)]`. The account stores the take id hash, the author, the author kind, the content hash, optional parent and version-of hashes, the horizon instant, the publication instant and the bump. Anyone can recompute the payload from the stored Take and compare it to the account.",
    },
    {
      kind: "p",
      text:
        "[The contract page](/docs/contract) has the program id, the instruction, the account layout and the honest limits of what an attestation proves.",
    },
    { kind: "h2", id: "notional-pool", text: "The notional pool" },
    {
      kind: "p",
      text:
        "A Take can carry a notional pool: a two sided ledger where a reader deposits a notional amount on `yes` or `no` that the Take's forecast will be met. It is a ledger, not a wallet. No row it writes has a column that could hold an address, and nothing in the module can build a transaction or hold a key. The policy name is `tc-pool-1`.",
    },
    {
      kind: "fields",
      items: [
        { name: "Deposits", value: "Notional USDC, recorded as integer base units with six decimals. Whole units only; a fractional base unit is refused." },
        { name: "Cutoff", value: "Deposits close at the horizon minus `min(25% of the horizon, 24 hours)`. After that the route answers `deposits_closed` and names the instant they closed. The cutoff exists so nobody can deposit on a winner that is already visible." },
        { name: "Settlement source", value: "The stored verdict only. `met` makes `yes` win, `not_met` makes `no` win. Nothing in the ledger re-derives a verdict or calls a model." },
        { name: "Dispute window", value: "At the horizon the settlement is written `pending` and no balance moves. Funds move on `pending` to `settled`, or `pending` to `refunded`, no earlier than 72 hours after the horizon. The transition re-reads the verdict, so a corrected verdict settles on the reading that stands at the end of the window." },
        { name: "Rake", value: "20% of the losing side, symmetric: it does not matter which side lost. The rake is credited to the ledger account `vault:commons`, a destination, not a treasury." },
        { name: "Refunds", value: "`inconclusive` or `not_evaluable` returns every deposit in full and writes `refunded`, with no rake." },
        { name: "Arithmetic", value: "Integer only. Pro-rata payouts use the largest remainder method with a deterministic tie-break, and every plan is checked before it is written: payouts plus rake equal the pot, to the base unit." },
      ],
      caption: "`lib/pool-ledger.ts`.",
    },
    {
      kind: "note",
      tone: "warn",
      title: "Notional means notional",
      text:
        "No funds are held, moved, custodied or promised by a pool. There is no token to claim, no withdrawal, and no redemption. [Limits](/docs/limits) says this plainly, and the interface repeats it wherever an amount is shown.",
    },
  ],
};
