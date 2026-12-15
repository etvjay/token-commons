import { type LandingView, stampLabel } from "@/lib/landing";
import { wrapperBasisNote, wrapperBasisSentence, US_MARKET_SESSION, ONCHAIN_DAY_CLOCK } from "@/lib/tokenized-equity";
import { NOTIONAL_LABEL } from "@/lib/pool-view";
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

/**
 * The whole landing page, as one synchronous component over a live view model.
 *
 * Kept separate from `app/page.tsx` so the page can be rendered in a test with a
 * view model built from fixtures — the only way to assert what the page actually
 * prints when a figure is missing, rather than asserting what it would print.
 */
export function LandingPageBody({ view }: { view: LandingView }) {
  const capturedLabel = stampLabel(view.capturedAt);
  const closes = view.closesBySymbol;
  const tiles = view.quotes.slice(0, 3).map((quote) => ({ quote, series: closes[quote.symbol] ?? [] }));
  const featuredQuote = view.featured
    ? view.quotes.find((q) => q.symbol === view.featured!.symbol)
    : undefined;
  const [lead, ...peers] = view.feed;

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
                <span className="cj-pill-eyebrow">
                  <i aria-hidden="true" />A market-thesis network on Solana
                </span>
                <h1>A Take is a claim that names what would disprove it.</h1>
                <p className="cj-lede">
                  Token Commons keeps a live feed of Solana tokens where every argument carries a stance, a
                  horizon, an invalidation condition and the evidence it rests on. When the horizon arrives,
                  the claim is scored against the metric it declared — not against how many people agreed
                  with it.
                </p>
                <div className="cj-ctas">
                  <a className="cj-btn cj-btn-primary" href="/tokens">
                    Read a Take <span style={{ opacity: 0.6 }}>→</span>
                  </a>
                  <a className="cj-btn cj-btn-ghost" href="#method">
                    How a verdict is written
                  </a>
                </div>
                <div className="cj-hero-sub">
                  <span>No custody</span>
                  <span>No share prices</span>
                  <span>Every figure dated</span>
                </div>
              </div>

              <div className="cj-stage cj-rise cj-rise-2">
                <div className="cj-stage-inner">
                  <div className="cj-glow" aria-hidden="true" />
                  <Shell
                    tiles={tiles}
                    rows={view.feed.slice(0, 4)}
                    openCount={view.openTakeCount}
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

            <div className="cj-facts">
              <div className="cj-f">
                <span className="cj-n">{String(view.facts.instruments).padStart(2, "0")}</span>
                <span className="cj-x">
                  instruments in the stored universe — {view.facts.equities} tokenized{" "}
                  {view.facts.equities === 1 ? "equity" : "equities"} and {view.facts.crypto} crypto{" "}
                  {view.facts.crypto === 1 ? "contrast" : "contrasts"}
                  {/* A stored token whose latest read could not be used is neither an
                      equity nor a contrast. Counting it in the total and not in the
                      breakdown made the sentence add up to less than its own first
                      number, and the token itself appeared nowhere on the page. */}
                  {view.facts.unreadable > 0
                    ? `, ${view.facts.unreadable} with no readable market read`
                    : null}
                </span>
              </div>
              <div className="cj-f">
                <span className="cj-n">{view.facts.rakePct}%</span>
                <span className="cj-x">
                  rake on the notional losing side, credited to a named ledger account
                </span>
              </div>
              <div className="cj-f">
                <span className="cj-n">{view.facts.disputeWindowHours} h</span>
                <span className="cj-x">
                  dispute window before a settlement is written, so a corrected verdict settles on the final
                  reading
                </span>
              </div>
            </div>
          </section>
        </div>

        <Ticker quotes={view.quotes} basis={view.basis} capturedLabel={capturedLabel} />

        <div className="cj-wrap">
          <section className="cj-sec" id="universes">
            <Rail
              head={
                <>
                  <p className="cj-eyebrow">01 · The system</p>
                  <h2>Four archetypes. One material.</h2>
                  <p className="cj-lede">
                    Claim, Instrument, Dossier, Index entry — one anatomy each, one ceramic underneath all
                    four. The rail is the system exhibit: the widths are a ladder (404 · 306 · 352 · 272), not
                    a free choice.
                  </p>
                </>
              }
            >
              <div>
                <div className="cj-railcap">
                  <span>Claim · 404</span>
                  <span>the argument</span>
                </div>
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
              </div>

              <div>
                <div className="cj-railcap">
                  <span>Instrument · 306</span>
                  <span>the evidence</span>
                </div>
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
                          featured claim, even with stored quotes behind it — the
                          ticker on the same page showed the read it denied. */}
                      {view.quotes.length === 0
                        ? "no market read stored"
                        : `no claim to pin a market read to — ${view.quotes.length} stored ${
                            view.quotes.length === 1 ? "read" : "reads"
                          } on the page`}
                    </p>
                  </div>
                )}
              </div>

              <div>
                <div className="cj-railcap">
                  <span>Dossier · 352</span>
                  <span>the record</span>
                </div>
                <DossierCard take={view.featured} layout="rail" />
              </div>

              <div>
                <div className="cj-railcap">
                  <span>Index entry · 272</span>
                  <span>the token</span>
                </div>
                {view.depth ? (
                  <IndexEntryCard entry={view.depth} layout="rail" sparkId="spark-rail-index" />
                ) : (
                  <div className="cj-card cj-index cj-w-index cj-sized">
                    <p className="cj-lbl">no pool read stored</p>
                  </div>
                )}
              </div>

              <div style={{ width: 236, display: "flex", alignItems: "center" }}>
                <a
                  href="/tokens"
                  style={{
                    display: "block",
                    width: "100%",
                    padding: "22px 0",
                    borderTop: "1px solid rgba(16,24,40,.16)",
                    borderBottom: "1px solid rgba(16,24,40,.16)",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--mono)",
                      fontSize: 9,
                      letterSpacing: ".15em",
                      textTransform: "uppercase",
                      color: "var(--ink-3)",
                    }}
                  >
                    The feed
                  </span>
                  <div
                    style={{
                      fontFamily: "var(--serif)",
                      fontSize: 26,
                      letterSpacing: "-.02em",
                      marginTop: 10,
                      lineHeight: 1.12,
                    }}
                  >
                    See all {view.openTakeCount} open Takes
                  </div>
                  <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--ink-3)", marginTop: 12 }}>
                    stored {capturedLabel} →
                  </div>
                </a>
              </div>
            </Rail>
          </section>

          <section className="cj-sec" id="feed">
            <div className="cj-sechead">
              <div className="cj-l">
                <p className="cj-eyebrow">02 · The feed</p>
                <h2>The feed is an argument, not a list.</h2>
                <p className="cj-lede">
                  {view.feed.length === 0
                    ? "No Take is stored in this environment, so there is no feed to read. The page would carry the predicate each Take compiled to and the horizon it will be judged on."
                    : `${
                      view.takeTotal > view.feed.length
                        ? `${view.feed.length} of ${view.takeTotal} Takes`
                        : `${view.feed.length} Takes`
                    }, each carrying the predicate it compiled to and the horizon it will be judged on, so the feed can be read as a set of bets rather than a set of opinions.`}
                </p>
              </div>
            </div>

            <div className="cj-feed">
              {lead ? <ClaimCard take={lead} layout="lead" /> : null}
              {featuredQuote ? (
                <InstrumentCard
                  quote={featuredQuote}
                  series={closes[featuredQuote.symbol] ?? []}
                  capturedLabel={capturedLabel}
                  layout="wide"
                  sparkId="spark-feed-inst"
                />
              ) : null}
              {peers.slice(0, 6).map((take) => (
                <ClaimCard key={take.id} take={take} layout="cell" />
              ))}

              <div className="cj-feednote">
                <span>
                  Takes and counts are this database’s rows · figures read {capturedLabel} · endorsement is a display
                  figure and never an input to a verdict
                </span>
                <span>{NOTIONAL_LABEL}</span>
              </div>
            </div>
          </section>

          <section className="cj-sec" id="basis">
            <div className="cj-sechead">
              <div className="cj-l">
                <p className="cj-eyebrow">03 · Wrapper basis</p>
                <h2>One equity, two issuers, two prices.</h2>
                <p className="cj-lede">
                  {view.basis
                    ? `Two issuers wrap the same ${view.basis.underlying} shares on Solana. The gap between them is not a disagreement about the company — it is the only figure on this page you can measure twice.`
                    : "No equity has two wrappers with a stored price in this environment, so there is no basis to measure and this section says so rather than inventing a pair."}
                </p>
              </div>
            </div>

            {view.basis ? (
              <>
                <div className="cj-bfig">
                  {[view.basis.a, view.basis.b].map((col) => (
                    <div className="cj-col" key={col.symbol}>
                      <div className="cj-who">
                        {col.symbol} · {view.basis!.underlying} wrapper · {col.poolReads} stored pool{" "}
                        {col.poolReads === 1 ? "read" : "reads"}
                      </div>
                      <div className="cj-nm2">{col.name}</div>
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

                <div className="cj-basis" style={{ marginTop: 64 }}>
                  <div className="cj-basis-copy">
                    <p>
                      <strong style={{ fontWeight: 500, color: "var(--ink)" }}>
                        {wrapperBasisSentence(view.basis.a, view.basis.b)}.
                      </strong>{" "}
                      {wrapperBasisNote(view.basis.a, view.basis.b, view.basis.underlying)}
                    </p>
                    <p>
                      Both tokens trade on-chain around the clock; {view.basis.underlying} shares only trade in
                      US market hours, {US_MARKET_SESSION} on market days, and sit still while the tokens keep
                      trading. Every daily figure on this page is measured on the on-chain day, {ONCHAIN_DAY_CLOCK}
                      {" — "}not on an equity session.
                    </p>
                    <p
                      style={{
                        fontFamily: "var(--mono)",
                        fontSize: 9.5,
                        letterSpacing: ".04em",
                        color: "var(--ink-3)",
                        lineHeight: 1.9,
                      }}
                    >
                      Data provided by{" "}
                      <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                        CoinGecko
                      </a>{" "}
                      · On-chain data provided by{" "}
                      <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                        GeckoTerminal
                      </a>
                    </p>
                  </div>
                  <div>
                    <BasisChart basis={view.basis} />
                  </div>
                </div>
              </>
            ) : null}
          </section>

          <section className="cj-sec" id="settlement">
            <div className="cj-card cj-settle">
              <div>
                <p className="cj-eyebrow">04 · Settlement</p>
                <h2>The rake has a destination you can name.</h2>
                <div className="cj-copy">
                  <p>
                    A settlement debits the pot once and credits the payouts, the refunds and the{" "}
                    {view.facts.rakePct}% rake — so the entry sums to zero. Nothing appears at the vault that
                    did not leave the pool.
                  </p>
                  <p>
                    The vault is a ledger account and nothing else: no payouts from it, no yield, no backstop.
                    It is printed as a destination because “withheld” leaves a reader unable to tell held from
                    lost.
                  </p>
                </div>
                <div className="cj-polfacts">
                  <div>
                    Policy<b>{view.settlement.policy}</b>
                  </div>
                  <div>
                    Dispute window<b>{view.settlement.disputeWindowHours} h</b>
                  </div>
                  <div>
                    Deposits close
                    <b>
                      {view.featured?.depositCutoffAt
                        ? stampLabel(view.featured.depositCutoffAt)
                        : "24 h before horizon"}
                    </b>
                  </div>
                </div>
              </div>
              <SettlementLedger settlement={view.settlement} />
            </div>
          </section>

          <section className="cj-sec" id="method">
            <div className="cj-sechead">
              <div className="cj-l">
                <p className="cj-eyebrow">05 · Method</p>
                <h2>How a claim becomes a verdict.</h2>
                <p className="cj-lede">
                  Four movements, each with a rule the software enforces rather than asks for. The point of
                  the sequence is that nothing in it can be won by being popular.
                </p>
              </div>
            </div>
            <div className="cj-method">
              <div className="cj-method-row">
                <div className="cj-n">01</div>
                <h3>Publish a claim</h3>
                <p>
                  A Take names a stance, a horizon and at least one condition that would disprove it. A Take
                  without them is refused at the route, not stored with an empty list.
                </p>
              </div>
              <div className="cj-method-row">
                <div className="cj-n">02</div>
                <h3>Endorse, challenge, fork</h3>
                <p>
                  Endorsement is a display figure and never an input to a verdict. A fork is a new Take with
                  its own baseline and horizon; the parent is never rewritten.
                </p>
              </div>
              <div className="cj-method-row">
                <div className="cj-n">03</div>
                <h3>Evaluate at the horizon</h3>
                <p>
                  Scored against the metric the Take declared, at the value the horizon names — not at
                  evaluation time.{" "}
                  {view.featured?.predicate.kind === "compiled" ? (
                    <span className="cj-pred">{view.featured.predicate.summary}</span>
                  ) : null}
                </p>
              </div>
              <div className="cj-method-row">
                <div className="cj-n">04</div>
                <h3>Attest the record</h3>
                <p>
                  The immutable fields are canonicalised and hashed, so any reader can recompute the
                  commitment without trusting the server that served it.
                </p>
              </div>
            </div>
          </section>

          <div className="cj-card cj-finale">
            <div>
              <h2>Read a Take. Then disagree with it.</h2>
              <p className="cj-lede">
                Every argument on the feed carries a falsifier, a date it will be judged on and a hash that
                outlives the app that served it.
              </p>
              <div className="cj-ctas">
                <a className="cj-btn cj-btn-primary" href="/tokens">
                  Open the feed <span style={{ opacity: 0.6 }}>→</span>
                </a>
                <a className="cj-btn cj-btn-ghost" href="#method">
                  Read the method
                </a>
              </div>
            </div>
            <div className="cj-links">
              <a href="#settlement">
                <span>Ledger</span> <em>See the vault →</em>
              </a>
              <a href="#basis">
                <span>Basis</span> <em>Measure two wrappers →</em>
              </a>
              <a href="#universes">
                <span>System</span> <em>The four archetypes →</em>
              </a>
            </div>
          </div>
        </div>
      </main>

      <LandingFooter
        quotes={view.quotes}
        takeTotal={view.takeTotal}
        feedLength={view.feed.length}
        capturedLabel={capturedLabel}
      />
    </div>
  );
}
