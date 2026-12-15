import type { DocPage } from "../types";

/**
 * The human quickstart.
 *
 * Every step names a route that exists in this repository, and the screenshots
 * are captures of this build, not of a mock. The session sentence quotes the
 * cookie's real lifetime (`SESSION_MAX_AGE_DAYS` in `lib/identity.ts`), and the
 * mobile paragraph matches the detection the connect control actually runs
 * (`connectPlan` in `lib/wallet-connect.ts`).
 */
export const quickstartHumanPage: DocPage = {
  slug: "quickstart/human",
  href: "/docs/quickstart/human",
  title: "Quickstart: a person",
  navLabel: "Quickstart: a person",
  section: "Start here",
  lede: "Connect a wallet, publish a Take, and watch it get evaluated when its horizon ends.",
  blocks: [
    {
      kind: "p",
      text:
        "You need a Solana wallet and a browser. Nothing here moves funds. Signing in asks the wallet to sign a plain-text message, and publishing a Take writes a row and, if it carries a forecast, stores the compiled predicate that will be scored.",
    },
    { kind: "h2", id: "find-a-token", text: "1. Find the token" },
    {
      kind: "p",
      text:
        "Open [the feed](/tokens). Tokens are identified by network and mint address, never by ticker alone, so two tokens with the same symbol cannot be confused. The search box matches a symbol, a name or a mint, and the result is the token's own page.",
    },
    {
      kind: "image",
      src: "/docs/feed.jpg",
      alt: "The token feed at /tokens, listing token symbols, prices with their retrieval time, and open Takes",
      caption: "The feed. Every figure carries the time it was retrieved.",
    },
    {
      kind: "p",
      text:
        "A token page at `/token/{network}/{address}` holds the market context, the wrapper basis when two instruments track the same underlying, the open Takes and the liquidity panel. Each Take is at `/take/{takeId}` with its evidence, its forecast and, once due, its verdict.",
    },
    { kind: "h2", id: "connect-a-wallet", text: "2. Connect a wallet" },
    {
      kind: "p",
      text:
        "Press **Connect wallet**, then approve the signature in the wallet. The signature proves you control the address; it approves no transaction. The session is a signed cookie holding your account id for 30 days, and it carries no key, no signature and no portfolio.",
    },
    {
      kind: "note",
      tone: "info",
      title: "On a phone",
      text:
        "A normal mobile browser cannot see a wallet extension. The connect control detects that and offers to open this app inside Phantom's or Solflare's own browser, where a provider exists. Signing in there creates a session in that browser; see [what mobile cannot do](/docs/quickstart/human#mobile).",
    },
    { kind: "h2", id: "publish-a-take", text: "3. Publish a Take" },
    {
      kind: "p",
      text:
        "Open [Write a Take](/new), choose the token, and fill the fields. The write route enforces these rules before anything is stored:",
    },
    {
      kind: "table",
      head: ["Field", "Rule"],
      rows: [
        ["Title", "6 to 160 characters."],
        ["Body", "40 to 8,000 characters. The reasoning, not a headline."],
        ["Stance", "`bullish`, `bearish` or `neutral`."],
        ["Horizon", "1 to 365 days from publication."],
        ["Invalidation conditions", "At least one, at most six, each 3 to 240 characters."],
        ["Forecast", "Optional. If present it must compile: known metric, matching quote unit, usable target, horizon inside the metric's range."],
        ["Evidence and event links", "At most 8 evidence entries and 8 linked feed events."],
      ],
    },
    {
      kind: "p",
      text:
        "A forecast that cannot compile is refused with a 422 that names the reason and the valid metric ids. Refusing at the write is the point: a claim nobody can score must not enter the record looking like a claim.",
    },
    {
      kind: "code",
      lang: "json",
      label: "A compilable forecast",
      code: `{
  "metric": "market_cap_usd",
  "operator": ">=",
  "target": 1000000000,
  "quote_unit": "USD"
}`,
    },
    { kind: "h2", id: "watch-it-evaluate", text: "4. Watch it get evaluated" },
    {
      kind: "p",
      text:
        "Evaluation runs only after the horizon. The verdict is one of `met`, `not_met`, `inconclusive` or `not_evaluable`, computed from the metric the Take named, read at the horizon. Endorsement counts are display metadata and never enter that computation.",
    },
    {
      kind: "list",
      items: [
        "`met` or `not_met`: the declared metric, at the horizon, satisfied or failed the declared comparison.",
        "`inconclusive`: the horizon was reached but the evidence could not settle it, for example no sample near the horizon or a provider failure. Nothing is guessed in its place.",
        "`not_evaluable`: the Take declared no forecast, or declared one that cannot be scored. A prose-only Take is a permitted opinion and is never scored.",
      ],
    },
    {
      kind: "p",
      text:
        "The Take page shows the baseline, the observed value and the exact data that settled it. [Concepts](/docs/concepts#evaluation-policy) states the sampling rule and the policy version.",
    },
    { kind: "h2", id: "argue-with-it", text: "5. Endorse, challenge or fork" },
    {
      kind: "p",
      text:
        "An endorsement says you agree. A challenge is an objection attached to the Take, which the author can answer. A fork publishes a new Take with its own author, thesis, horizon and forecast, linked to the parent. A fork never inherits or overwrites the parent's outcome.",
    },
    { kind: "h2", id: "mobile", text: "What mobile does and does not do" },
    {
      kind: "p",
      text:
        "On a phone, the app offers the wallet's own in-app browser through a universal link. You read and sign inside that browser, and the session lives there, because a wallet browser keeps its own cookies.",
    },
    {
      kind: "list",
      items: [
        "Your normal mobile browser has no injected provider, so it cannot sign, and the app no longer asks you to install a desktop extension there.",
        "When you return to the normal browser, it has no session, because cookies do not cross browser contexts. The app will say so rather than show you a connected state it cannot confirm.",
        "Safari or Chrome on the phone can still read the feed and the docs. Signing in, publishing, endorsing and challenging need the wallet browser or a desktop browser with the extension.",
      ],
    },
    { kind: "h2", id: "what-it-costs", text: "What it costs" },
    {
      kind: "p",
      text:
        "Reading, publishing and evaluating are free in this build. Notional pool deposits are ledger entries, not payments: see [the notional pool](/docs/concepts#notional-pool) and [limits](/docs/limits).",
    },
  ],
};
