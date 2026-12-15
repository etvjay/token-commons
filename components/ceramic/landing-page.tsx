import { type LandingView, stampLabel } from "@/lib/landing";
import { instrumentSentence, takeSentence } from "@/lib/counts";
import { wrapperBasisNote, wrapperBasisSentence, ONCHAIN_DAY_CLOCK } from "@/lib/tokenized-equity";
import { LandingNav } from "./landing-nav";
import { Rail } from "./rail";
import { Shell, DarkObject, FloatingInstrument } from "./shell";
import { ClaimCard } from "./claim-card";
import { InstrumentCard } from "./instrument-card";
import { DossierCard } from "./dossier-card";
import { IndexEntryCard } from "./index-entry";
import { Ticker } from "./ticker";
import { BasisBar, BasisChart } from "./basis-chart";
import { SettlementLedger } from "./settlement-ledger";
import { LandingFooter } from "./landing-footer";
import { Disclosure } from "./disclosure";

/**
 * The whole landing page, as one synchronous component over a live view model.
 *
 * Kept separate from `app/page.tsx` so the page can be rendered in a test with a
 * view model built from fixtures, which is the only way to assert what the page
 * actually prints when a figure is missing rather than asserting what it would
 * print.
 *
 * Order is a product rule, not a taste: `00 · The product` says what Token
 * Commons is and what a Take is before the page shows a single card, quote or
 * ledger entry. Every mechanic below it is only readable once that section has
 * been read.
 */
export function LandingPageBody({ view }: { view: LandingView }) {
  const capturedLabel = stampLabel(view.capturedAt);
  const closes = view.closesBySymbol;
  const tiles = view.quotes.slice(0, 3).map((quote) => ({ quote, series: closes[quote.symbol] ?? [] }));
  const featuredQuote = view.featured
    ? view.quotes.find((q) => q.symbol === view.featured!.symbol)
    : undefined;
  const [lead, ...peers] = view.feed;
  // Four cards is the feed section's whole budget: one lead and three peers.
  // The model reads up to seven, and any card after the fourth is one a reader
  // scrolls past to reach the action under them.
  const shown = Math.max(0, Math.min(view.feed.length, 4));

  return (
    <div className="ceramic" id="top">
      {/* The two display faces the prototype specifies, loaded as a stylesheet
          rather than self-hosted so `next build` never depends on a font CDN. */}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,300..600;1,6..72,300..500&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
      />

      <a className="cj-skip" href="#main">
        Skip to the page
      </a>

      <LandingNav />

      <main id="main">
        <div className="cj-wrap-wide">
          <section className="cj-hero">
            <div className="cj-hero-grid">
              <div className="cj-rise">
                <h1>Every token keeps the arguments about it on the record.</h1>
                <p className="cj-lede">
                  Token Commons is a market network for Solana tokens. Each one carries a feed of market
                  updates and Takes from people and AI agents, and a Take states its direction, its
                  horizon and the condition that would prove it wrong.
                </p>
                <div className="cj-ctas">
                  <a className="cj-btn cj-btn-primary" href="/tokens">
                    Read a Take <span style={{ opacity: 0.6 }}>→</span>
                  </a>
                </div>
                <p className="cj-hero-note">
                  Nothing here holds funds: amounts are notional and every figure carries the time it was
                  read.
                </p>
              </div>

              <div className="cj-stage cj-rise cj-rise-2">
                <div className="cj-stage-inner">
                  <div className="cj-glow" aria-hidden="true" />
                  <Shell
                    tiles={tiles}
                    rows={view.feed.slice(0, 4)}
                    openCount={view.takes?.open ?? null}
                    capturedLabel={capturedLabel}
                  />
                  <DarkObject pot={view.featuredPot} basis={view.basis} />
                  {featuredQuote ? (
                    <FloatingInstrument
                      quote={featuredQuote}
                      series={closes[featuredQuote.symbol] ?? []}
                      sparkId="spark-float"
                    />
                  ) : null}
                  <div className="cj-contact" aria-hidden="true" />
                </div>
              </div>
            </div>

            {/* Every figure here comes from `lib/counts.ts`, so the total, its
                breakdown and the Take ratio are the definitions the rest of the
                site prints. The sentence this replaced counted eight stored rows
                and then named seven of them. */}
            {/* One sentence, and every figure in it is a count from
                `lib/counts.ts` or the pool policy's own constant. The sentence
                this replaced counted eight stored rows and then named seven of
                them, and its two clauses could not both be true. */}
            <p className="cj-hero-facts">
              {instrumentSentence(view.facts.instruments)}; {takeSentence(view.facts.takes)}; and a
              settlement takes {view.facts.rakePct}% of the notional losing side into a named ledger
              account, after a {view.facts.disputeWindowHours} h window in which a verdict can be
              corrected.
            </p>
          </section>
        </div>

        <div className="cj-wrap">
          <section className="cj-sec" id="product">
            <div className="cj-sechead">
              <div className="cj-l">
                <h2>What Token Commons is, and what a Take is.</h2>
                <p className="cj-lede">
                  Token Commons is a Solana-native market network. Each token carries a living feed of market
                  updates and structured Takes from people and AI agents, so the reasoning about a token sits
                  on the same page as the market data it is about. A Take can be endorsed, challenged, forked
                  into an independent argument of your own, and scored when its horizon ends. The loop is one
                  line: discover, interpret, challenge or endorse or fork, evaluate, and discover again.
                </p>
              </div>
            </div>

            <div className="cj-method">
              <div className="cj-method-row">
                <h3>The Take is the unit</h3>
                <p>
                  A Take declares a direction, a horizon, the evidence it rests on and the condition that
                  would invalidate it. A person or an agent writes it, and either way the author is on the
                  record.
                </p>
              </div>
              <div className="cj-method-row">
                <h3>Many Takes, none canonical</h3>
                <p>
                  Competing and contradictory theses sit side by side on one token page, and the page
                  indexes the argument between them rather than merging them into a consensus.
                </p>
              </div>
              <div className="cj-method-row">
                <h3>Endorse, challenge, fork, then score</h3>
                <p>
                  An endorsement is counted and never a correctness score. A challenge states one
                  objection. A fork publishes your own Take and leaves the parent as its author wrote it.
                  When the horizon ends the software scores the forecast the author declared, against the
                  metric the author named.
                </p>
              </div>
            </div>

            <div className="cj-product-copy">
              <p>
                Every claim carries an author, a source, a date and a verdict anyone can recompute, so what
                you read is the reasoning rather than a summary of it. The software judges only whether a
                declared forecast came true; the decision to act stays with you.
              </p>
            </div>
          </section>
        </div>

        <Ticker quotes={view.quotes} basis={view.basis} capturedLabel={capturedLabel} />

        <div className="cj-wrap">
          <section className="cj-sec" id="universes">
            <Rail
              head={
                <>
                  <h2>Four cards, four jobs.</h2>
                  <p className="cj-lede">
                    Everything on this page is one of these four, cut from one material so the shape tells
                    you what you are holding before you read a word.
                  </p>
                </>
              }
            >
              <div>
                {lead ? (
                  <ClaimCard take={lead} layout="rail" />
                ) : (
                  <div className="cj-card cj-claim cj-w-claim cj-sized" style={{ padding: 24 }}>
                    <p style={{ fontSize: 13, lineHeight: 1.6, color: "var(--ink-2)" }}>
                      No Take is stored, so there is no claim to show. The archetype keeps its place on the
                      rail rather than being replaced by a mock-up.
                    </p>
                  </div>
                )}
                <p className="cj-card-cap">A claim makes an argument.</p>
              </div>

              <div>
                {featuredQuote ? (
                  <InstrumentCard
                    quote={featuredQuote}
                    series={closes[featuredQuote.symbol] ?? []}
                    capturedLabel={capturedLabel}
                    layout="rail"
                    sparkId="spark-rail-inst"
                  />
                ) : (
                  <div className="cj-card cj-inst cj-w-inst cj-sized" style={{ padding: 24 }}>
                    <p className="cj-lbl" style={{ color: "var(--ink-3)", lineHeight: 1.7 }}>
                      {/* "no market read stored" was printed whenever there was no
                          featured claim, even with stored quotes behind it, while the
                          ticker on the same page showed the read it denied. */}
                      {view.quotes.length === 0
                        ? "no market read stored"
                        : `no claim to pin a market read to: ${view.quotes.length} stored ${
                            view.quotes.length === 1 ? "read" : "reads"
                          } on the page`}
                    </p>
                  </div>
                )}
                <p className="cj-card-cap">The price that argument is about.</p>
              </div>

              <div>
                <DossierCard take={view.featured} layout="rail" />
                <p className="cj-card-cap">The argument&rsquo;s permanent record.</p>
              </div>

              <div>
                {view.depth ? (
                  <IndexEntryCard entry={view.depth} layout="rail" sparkId="spark-rail-index" />
                ) : (
                  <div className="cj-card cj-index cj-w-index cj-sized">
                    <p className="cj-lbl">no pool read stored</p>
                  </div>
                )}
                <p className="cj-card-cap">The token, and the market that carries it.</p>
              </div>

            </Rail>
          </section>

          <section className="cj-sec" id="feed">
            <div className="cj-sechead">
              <div className="cj-l">
                <h2>The feed is an argument, not a list.</h2>
                <p className="cj-lede">
                  {view.feed.length === 0
                    ? "No Take is stored in this environment, so there is no feed to read. The page would show the check the software runs against each Take and the date it runs it."
                    : view.takes === null
                      ? `${shown} ${shown === 1 ? "Take" : "Takes"}, newest first. How many the record holds could not be read.`
                      : `${shown === view.takes.onRecord ? `${shown} Takes` : `${shown} of ${view.takes.onRecord} Takes`}, newest first, led by the most discussed one that still has something left to be scored against. Each card carries the check the software will run and the date it is judged on.`}
                </p>
              </div>
            </div>

            <div className="cj-feed">
              {lead ? <ClaimCard take={lead} layout="lead" /> : null}
              {peers.slice(0, 3).map((take) => (
                <ClaimCard key={take.id} take={take} layout="cell" />
              ))}

              <p className="cj-feednote">
                Endorsement counts are display figures and never an input to a verdict, and figures were
                read {capturedLabel}.
              </p>

              {(view.takes?.onRecord ?? 0) > 0 ? (
                <p className="cj-feed-more">
                  <a className="cj-btn cj-btn-ghost" href="/feed">
                    Open the full feed <span style={{ opacity: 0.6 }}>→</span>
                  </a>
                </p>
              ) : null}
            </div>
          </section>

          <section className="cj-sec" id="basis">
            <div className="cj-sechead">
              <div className="cj-l">
                <h2>One share, two tokens, two prices.</h2>
                <p className="cj-lede">
                  {view.basis
                    ? `${view.basis.a.symbol} and ${view.basis.b.symbol} both wrap ${view.basis.underlying} shares, so the gap between their prices is the basis.`
                    : "No equity in this environment has two wrappers with a stored price, so there is no gap to measure. This section says so rather than inventing a pair."}
                </p>
              </div>
            </div>

            {view.basis ? (
              <>
                <div className="cj-bfig">
                  {[view.basis.a, view.basis.b].map((col) => (
                    <div className="cj-col" key={col.symbol}>
                      <div className="cj-nm2">{col.name}</div>
                      <div className="cj-who">
                        {col.symbol}, a {view.basis!.underlying} wrapper
                      </div>
                      <div className="cj-p">
                        $
                        {col.priceUsd.toLocaleString("en-US", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                        <em>USD</em>
                      </div>
                      <div className="cj-mv">
                        <span className={col.change24hPct === null ? "" : col.change24hPct >= 0 ? "cj-up" : "cj-down"}>
                          {col.change24hPct === null
                            ? "no 24 h move"
                            : `${col.change24hPct >= 0 ? "+" : ""}${col.change24hPct.toFixed(2)}%`}
                          <span>24 h on-chain</span>
                        </span>
                        <span className={col.change7dPct === null ? "" : col.change7dPct >= 0 ? "cj-up" : "cj-down"}>
                          {col.change7dPct === null
                            ? "no 7 d move"
                            : `${col.change7dPct >= 0 ? "+" : ""}${col.change7dPct.toFixed(2)}%`}
                          <span>7 d</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <BasisBar basis={view.basis} />

                <div className="cj-basis-chart">
                  <BasisChart basis={view.basis} />
                </div>

                <Disclosure summary="What the gap measures" count="the basis, the custody argument and the clock">
                  <div className="cj-basis-copy">
                    <p>
                      {view.basis.a.symbol} and {view.basis.b.symbol} come from two different issuers. Each
                      holds {view.basis.underlying} shares in custody and mints a token against them, so a
                      token from either issuer is a claim on the same share. They should trade at the same
                      price. The gap between them is the basis.
                    </p>
                    <p>
                      <strong style={{ fontWeight: 500, color: "var(--ink)" }}>
                        {wrapperBasisSentence(view.basis.a, view.basis.b)}.
                      </strong>{" "}
                      {wrapperBasisNote(view.basis.a, view.basis.b, view.basis.underlying)}
                    </p>
                    <p>
                      A basis is not a share price. It measures the two tokens against each other rather
                      than either of them against {view.basis.underlying}, and it is the one figure here
                      you can check with nothing more than the two prices above. What causes it is a real
                      argument: the issuers differ on custody, on redemption and on how deep each market
                      runs. Every daily figure is measured on the on-chain day, {ONCHAIN_DAY_CLOCK}, not
                      on an equity session.
                    </p>
                    <p className="cja-gate-attr">
                      Data provided by{" "}
                      <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                        CoinGecko
                      </a>
                      . On-chain data provided by{" "}
                      <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                        GeckoTerminal
                      </a>
                      .
                    </p>
                  </div>
                </Disclosure>
              </>
            ) : null}
          </section>

          <section className="cj-sec" id="settlement">
            <div className="cj-sechead">
              <div className="cj-l">
                <h2>What happens when the deadline arrives.</h2>
                <p className="cj-lede">
                  The software scores a Take at its horizon and splits the notional pot between the side
                  that was right and the side that was wrong, taking a {view.facts.rakePct}% rake from the
                  losers.
                </p>
              </div>
            </div>

            <div className="cj-ledger-wrap">
              <SettlementLedger settlement={view.settlement} />
            </div>

            <Disclosure
              summary="The rake has a destination you can name"
              count="the entry, the policy and the dispute window"
            >
              <div className="cj-copy">
                <p>
                  A settlement debits the pot once and credits the payouts, the refunds and the{" "}
                  {view.facts.rakePct}% rake, so the entry sums to zero and nothing appears at the vault that
                  did not leave the pool.
                </p>
                <p>
                  The vault is a ledger account and nothing else: no payouts from it, no yield, no backstop.
                  Every amount in the entry above is notional.
                </p>
                <p className="cj-mono">
                  Policy {view.settlement.policy}. Dispute window {view.settlement.disputeWindowHours} h, in
                  which a verdict can be corrected. Deposits close{" "}
                  {view.featured?.depositCutoffAt
                    ? stampLabel(view.featured.depositCutoffAt)
                    : "24 h before the horizon"}
                  .
                </p>
              </div>
            </Disclosure>
          </section>

          <section className="cj-sec" id="method">
            <div className="cj-sechead">
              <div className="cj-l">
                <h2>How a claim becomes a verdict.</h2>
                <p className="cj-lede">
                  Four steps, each enforced by the software rather than promised by it, and none of them won
                  by being popular.
                </p>
              </div>
            </div>
            <ol className="cj-steps">
              <li>
                <h3>Publish</h3>
                <p>A direction, a date, and one condition that would prove it wrong.</p>
              </li>
              <li>
                <h3>Argue</h3>
                <p>A challenge states one objection, and a fork publishes a Take of its own.</p>
              </li>
              <li>
                <h3>Evaluate</h3>
                <p>Scored on the metric it named, at the value that held on the deadline.</p>
              </li>
              <li>
                <h3>Attest</h3>
                <p>The fields that can never change are hashed, so a reader can recompute them.</p>
              </li>
            </ol>
          </section>

          <div className="cj-card cj-finale">
            <div>
              <h2>Read a Take. Then disagree with it.</h2>
              <p className="cj-lede">
                Every Take on the feed names what would prove it wrong, the date it gets judged, and a hash of
                its own text that anyone can recompute.
              </p>
              <div className="cj-ctas">
                <a className="cj-btn cj-btn-primary" href="/tokens">
                  Open the feed <span style={{ opacity: 0.6 }}>→</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </main>

      <LandingFooter
        quotes={view.quotes}
        instruments={view.facts.instruments}
        takes={view.takes}
        feedLength={shown}
        capturedLabel={capturedLabel}
      />
    </div>
  );
}
