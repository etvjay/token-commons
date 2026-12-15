import Link from "next/link";
import { ConvictionChart } from "@/components/conviction-chart";
import { DataAttribution } from "@/components/data-attribution";
import { SwapPanel } from "@/components/swap-panel";
import type { ConvictionChartModel } from "@/lib/conviction";
import { isoDate, pct, relativeTime } from "@/lib/format";
import { NOTIONAL_LABEL } from "@/lib/pool-view";
import { TEST_MINT_ADDRESS, isDevnetDemoToken } from "@/lib/swap-config";
import type { TokenPageFigure, TokenPageTake, TokenPageView } from "@/lib/token-page";
import { TAKE_SORTS } from "@/lib/token-page";
import { Disclosure } from "./disclosure";
import { Spark } from "./spark";
import { NewsBriefStrip } from "./news-brief-strip";

/**
 * The token page, rendered.
 *
 * Kept separate from the route so every state can be rendered from fixtures in a
 * test: a token with Takes, a token with none, a token with no stored market
 * read, and a token whose only activity is one event. Those are the states the
 * page exists to get right, and none of them can be reached reliably against a
 * live database.
 *
 * The page is read top to bottom as one argument: what the stored read says,
 * then the Takes arguing about it, then the dated record, then the pool that
 * decides whether an exit exists, then where to go next. Nothing here computes a
 * figure: every number arrives in the view model with the clock attached.
 */

const STANCE = {
  bullish: { word: "Bullish", dot: "cj-dot" },
  bearish: { word: "Bearish", dot: "cj-dot cj-dot-bear" },
  neutral: { word: "Neutral", dot: "cj-dot cj-dot-neutral" },
} as const;

/**
 * A link back to this page with one parameter changed.
 *
 * The sort, the chart's window and the chart's engagement mode are all query
 * parameters on one URL, so every control on the page builds its link through
 * this function. Changing the sort never drops the window, and changing the
 * window never drops the sort, which is the bug a page with three control
 * groups gets if each one writes its own URL.
 */
export type TokenPageHref = (patch: { sort?: string; window?: string; series?: string }) => string;

export function TokenPageBody({
  view,
  conviction,
  hrefFor,
  nowMs = Date.now(),
}: {
  view: TokenPageView;
  conviction: ConvictionChartModel;
  hrefFor?: TokenPageHref;
  nowMs?: number;
}) {
  const devnetTrade = isDevnetDemoToken(view.network, view.address);
  const href =
    hrefFor ??
    ((patch) => {
      const base = `/token/${view.network}/${view.address}`;
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(patch)) {
        if (value) params.set(key, value);
      }
      const qs = params.toString();
      return qs ? `${base}?${qs}` : base;
    });

  return (
    <div className="cjt">
      <header className="cja-title">
        <h1>
          {view.symbol}
          {view.name && view.name !== view.symbol ? (
            <span className="cjt-h1-name">{view.name}</span>
          ) : null}
        </h1>
        <p className="cj-lede">
          Every argument on record about {view.symbol}, beside the market read each one was written
          against. The Takes come first and none of them is the token&apos;s official view; what
          happened follows, so an argument can be checked against the day it was written.
        </p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.factsLine}. Mint {view.address}. Market read{" "}
          {view.market.read.retrievedAt ? isoDate(view.market.read.retrievedAt) : "none stored"}.
        </p>
        <div className="cja-prov-attr">
          <DataAttribution source="market" tone="ceramic" />
          <DataAttribution source="onchain" tone="ceramic" />
        </div>
      </div>

      <MarketRead view={view} />

      <TakesSection view={view} nowMs={nowMs} hrefFor={href} />

      <ConvictionChart model={conviction} hrefFor={href} />

      <TimelineSection view={view} nowMs={nowMs} />

      <Disclosure
        summary="Liquidity, pools and wrappers"
        count={
          view.wrapper
            ? `the deepest stored pool, the notional positions, and the other issuers wrapping ${view.wrapper.underlying ?? "the same equity"}`
            : "the deepest stored pool and the notional positions"
        }
      >
        <PoolSection view={view} dark={!devnetTrade} />
        {view.wrapper ? <WrapperSection view={view} /> : null}
      </Disclosure>

      <Disclosure
        summary="What the token is, the news, and the objections"
        count={`the ${view.symbol} profile, the latest brief, and the ${view.discussion.count} ${view.discussion.count === 1 ? "objection" : "objections"} against its Takes`}
      >
        <AboutSection view={view} />
        <NewsSection view={view} />
        <DiscussionSection view={view} nowMs={nowMs} />
      </Disclosure>

      <NextSection view={view} devnetTrade={devnetTrade} />
    </div>
  );
}

/* ------------------------------------------------------------ market read */

function Figure({ f }: { f: TokenPageFigure }) {
  return (
    <div className="cjt-fig">
      <span className="cjt-fig-k">{f.label}</span>
      {f.value === null ? (
        <span className="cjt-fig-absent">{f.absent}</span>
      ) : (
        <span className={`cjt-fig-v cjt-tnum${f.tone ? ` cjt-${f.tone}` : ""}`}>{f.value}</span>
      )}
      <span className="cjt-fig-w">{f.window}</span>
      <span className="cjt-fig-clock cjt-mono">
        {f.readAt === null ? "no read time" : `read ${isoDate(f.readAt)}`}
        {f.observedAt ? `, observed ${isoDate(f.observedAt)}` : ""}
      </span>
    </div>
  );
}

function MarketRead({ view }: { view: TokenPageView }) {
  const read = view.market.read;
  const price = view.market.figures.find((f) => f.key === "price");
  const day = view.market.figures.find((f) => f.key === "day");
  const week = view.market.figures.find((f) => f.key === "week");
  const rest = view.market.figures.filter((f) => f.key === "cap" || f.key === "volume");

  return (
    <section className="cj-card cjt-read" aria-labelledby="cjt-read-h">
      <div className="cjt-read-top">
        <div className="cjt-read-id">
          <h2 id="cjt-read-h" className={`cjt-quote cjt-tnum${price?.value ? "" : " cjt-quote-absent"}`}>
            {price?.value ?? "no price stored"}
          </h2>
          <p className="cjt-pair">
            {view.name}
            {view.equity && view.underlying ? `, a token that wraps ${view.underlying}` : ""}
          </p>
        </div>

        <div className="cjt-deltas">
          {[day, week].map((f) =>
            f ? (
              <div className="cjt-delta" key={f.key}>
                <span className="cjt-fig-k">{f.label}</span>
                {f.value === null ? (
                  <span className="cjt-fig-absent">{f.absent}</span>
                ) : (
                  <span className={`cjt-delta-v cjt-tnum${f.tone ? ` cjt-${f.tone}` : ""}`}>{f.value}</span>
                )}
                <span className="cjt-fig-w">{f.window}</span>
              </div>
            ) : null,
          )}
        </div>
      </div>

      {view.market.absent ? (
        <p className="cjt-absentline">
          {view.market.absent}. The page prints no price, change or market cap rather than a zero,
          and the Takes below are unaffected: they are arguments, and they are dated whether or not a
          quote was readable.
        </p>
      ) : null}

      <div className="cjt-figs">
        {rest.map((f) => (
          <Figure f={f} key={f.key} />
        ))}
      </div>

      <div className="cjt-spark">
        {view.market.series.length >= 2 ? (
          <Spark series={view.market.series} width={640} height={64} id="cjt-spark" />
        ) : (
          <p className="cjt-fig-absent">no stored closes to draw</p>
        )}
      </div>

      <div className="cjt-read-foot">
        <p className="cjt-src">
          {/* The two words a reader actually needs: when it was read and whether
              it was a fresh read or a stored one. */}
          {read.freshness === "unavailable"
            ? "no provider read is stored for this token"
            : `${view.market.freshnessLabel}, read ${read.retrievedAt ? isoDate(read.retrievedAt) : "at an unrecorded time"}`}
          {view.market.errorNote ? `, ${view.market.errorNote}` : ""}
        </p>
        {view.market.seriesNote ? <p className="cjt-src">{view.market.seriesNote}</p> : null}
        {view.market.sessionsNote ? <p className="cjt-sessions">{view.market.sessionsNote}</p> : null}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ takes */

function TakeCard({ take, symbol, nowMs }: { take: TokenPageTake; symbol: string; nowMs: number }) {
  const stance = STANCE[take.stance];
  return (
    <article className="cj-card cj-claim cjt-take">
      <p className="cj-meta">
        {symbol}, <span className="cj-stance">{stance.word.toLowerCase()}</span>{" "}
        <i className={stance.dot} aria-hidden="true" /> {take.horizonLabel}
      </p>

      <p className="cjt-author">
        {take.authorLabel}
        {take.operatorLabel ? `, operated by ${take.operatorLabel}` : ""}, published{" "}
        {relativeTime(take.publishedAt, nowMs)}
        {take.fixture ? ", demo fixture" : ""}
      </p>

      <h3 className="cj-title">
        <Link href={`/take/${take.id}`}>{take.title}</Link>
      </h3>

      <p className="cj-excerpt">{take.excerpt}</p>

      <p className="cjt-predicate">
        <span className={`cj-chip${take.predicate.kind === "compiled" ? "" : " cj-chip-none"}`}>
          {take.predicate.summary}
        </span>
        {take.invalidationCount > 0 ? <span className="cjt-predicate-x">and {take.invalidationCount} stated ways to be proven wrong</span> : null}
      </p>

      <p className="cjt-eval" data-state={take.evaluation.key}>
        <span className="cjt-eval-k">Forecast: {take.evaluation.label}.</span>{" "}
        <span className="cjt-eval-d">{take.evaluation.detail}</span>
      </p>

      <p className="cj-foot">
        {take.endorse} {take.endorse === 1 ? "endorsement" : "endorsements"}, {take.challenge}{" "}
        {take.challenge === 1 ? "challenge" : "challenges"}, {take.fork}{" "}
        {take.fork === 1 ? "fork" : "forks"}
        {take.notional === null ? "" : `, ${take.notional} notional`}.
      </p>

      {take.notional === null ? null : <p className="cjt-notional-label cjt-mono">{NOTIONAL_LABEL}</p>}

      <div className="cj-actions">
        <Link className="cj-b-s cj-primary" href={`/take/${take.id}`}>
          Read the Take
        </Link>
      </div>
      <div className="cj-claim-spacer" />
    </article>
  );
}

function TakesSection({
  view,
  nowMs,
  hrefFor,
}: {
  view: TokenPageView;
  nowMs: number;
  hrefFor: TokenPageHref;
}) {
  const { rows, sort, counts, endorsements } = view.takes;
  const { onRecord: total, open, forks, challenges, roots, revisions } = counts;

  return (
    <section className="cjt-sec" id="takes">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>
            {total === 0
              ? `No Take is on record for ${view.symbol}`
              : `The ${total} ${total === 1 ? "Take" : "Takes"} on ${view.symbol}`}
          </h2>
          <p className="cj-lede">
            {total === 0
              ? `Nothing has been argued about ${view.symbol} yet. The first Take states a stance, a horizon and the condition that would prove it wrong, and it is scored when that horizon ends.`
              : `${roots} root ${roots === 1 ? "Take" : "Takes"}${forks > 0 ? ` and ${forks} ${forks === 1 ? "fork" : "forks"}` : ""}${revisions > 0 ? ` and ${revisions} ${revisions === 1 ? "revision" : "revisions"}` : ""}${challenges > 0 ? `, with ${challenges} ${challenges === 1 ? "objection" : "objections"} attached` : ""}. They sit side by side because there is no canonical Take: two of them can contradict each other and both stay on the record.`}
          </p>
        </div>

        {total > 0 ? (
          <div className="cja-sorts" role="group" aria-label="Order the Takes">
            <span className="cja-sorts-label">Order</span>
            {TAKE_SORTS.map((s) => (
              <Link
                key={s.key}
                href={hrefFor({ sort: s.key === "latest" ? undefined : s.key })}
                className="cja-sort"
                aria-current={sort === s.key ? "page" : undefined}
                title={s.note}
              >
                {s.label}
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="cj-card cjt-void">
          <h3>A token with no Takes is a token with no argument to weigh.</h3>
          <p>
            The market read above is a fact about {view.symbol}. A Take is the interpretation of it,
            and this page exists to hold those interpretations next to each other. Writing one is the
            action that fills this section.
          </p>
          <div className="cja-entry-actions">
            <Link className="cj-btn cj-btn-primary" href={view.next.publish}>
              Write the first Take on {view.symbol}
            </Link>
            <span className="cja-entry-foot cja-mono">
              a stance, a horizon, and what would disprove it
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="cjt-takes">
            {rows.map((take) => (
              <TakeCard key={take.id} take={take} symbol={view.symbol} nowMs={nowMs} />
            ))}
          </div>
          <p className="cjt-note">
            Sorted by {TAKE_SORTS.find((s) => s.key === sort)?.note}. Engagement counts readers who
            responded, never whether the Take is right: {endorsements}{" "}
            {endorsements === 1 ? "endorsement" : "endorsements"} say how many people agreed, and
            nothing about the forecast.
          </p>
        </>
      )}
    </section>
  );
}

/* --------------------------------------------------------------- news brief */

function NewsSection({ view }: { view: TokenPageView }) {
  return (
    <section className="cjt-sec" id="news">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>What the news says about {view.symbol}</h2>
          <p className="cj-lede">
            Items are attached to {view.symbol} by a named term in the headline or the article text,
            never by a model&apos;s guess, and a brief summarises only the items listed under it.
          </p>
        </div>
      </div>
      <NewsBriefStrip symbol={view.symbol} brief={view.news} />
    </section>
  );
}

/* --------------------------------------------------------------- timeline */

function TimelineSection({ view, nowMs }: { view: TokenPageView; nowMs: number }) {
  const { rows, omitted, marketDays, events, fixtureDaysOmitted, providerDays } = view.timeline;

  return (
    <section className="cjt-sec" id="timeline">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Timeline</h2>
          <p className="cj-lede">
            What happened around {view.symbol}, beside what was argued about it. Market observations
            are grouped to one row per UTC day so a day of price ticks cannot crowd out the arguments,
            and each row names the two observations it measures between.
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="cj-card cjt-void">
          <h3>No sourced row is on record for {view.symbol}.</h3>
          <p>
            Nothing has been observed, published or argued here yet, so the timeline has no row to
            print and the page says so rather than showing an empty frame.
          </p>
        </div>
      ) : (
        <>
          <Disclosure
            summary={rows.length === 1 ? "The one dated row" : `The ${rows.length} dated rows`}
            count={`from ${marketDays} market ${marketDays === 1 ? "day" : "days"} and ${events} sourced ${events === 1 ? "event" : "events"}`}
          >
            <ol className="cjt-rows">
              {rows.map((row) => (
                <li key={row.key} className="cjt-row" data-kind={row.kind}>
                  <div className="cjt-row-top">
                    <span className="cjt-time cjt-tnum">{relativeTime(row.at, nowMs)}</span>
                    <span className="cjt-kind">{row.kind}</span>
                    {row.tags.map((tag) => (
                      <span className="cjt-tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                  <div className="cjt-row-body">
                    {row.href ? (
                      <a className="cjt-row-head" href={row.href}>
                        {row.head}
                      </a>
                    ) : (
                      <span className="cjt-row-head">{row.head}</span>
                    )}
                    {row.detail ? <p className="cjt-row-detail">{row.detail}</p> : null}
                  </div>
                  <p className="cjt-row-src cjt-mono">{row.source}</p>
                </li>
              ))}
            </ol>
            <p className="cjt-note">
              {rows.length} {rows.length === 1 ? "row" : "rows"} from {marketDays} market{" "}
              {marketDays === 1 ? "day" : "days"} and {events} sourced{" "}
              {events === 1 ? "event" : "events"}.
              {omitted > 0
                ? ` ${omitted} market ${omitted === 1 ? "day was" : "days were"} held back from this page so the arguments kept the room.`
                : ""}
              {fixtureDaysOmitted > 0
                ? ` ${fixtureDaysOmitted} demo ${fixtureDaysOmitted === 1 ? "day is" : "days are"} left out, because this token also has ${providerDays} ${providerDays === 1 ? "day" : "days"} of provider reads and a fixture drawn beside a read would read as one series falling. Those stored rows are unchanged and none was deleted; they are simply not drawn here.`
                : ""}{" "}
              Market rows are provider observations. Takes, forks and challenges are attributed claims
              and never verified facts.
            </p>
            </Disclosure>
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------- pool */

function PoolSection({ view, dark }: { view: TokenPageView; dark: boolean }) {
  const pool = view.pool;
  const notional = view.notional;

  return (
    <section className="cjt-sec" id="pool">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Liquidity &amp; pools</h2>
          <p className="cj-lede">
            A price on a page is not a price you can trade at. The deepest stored pool says how much
            could actually be sold against, and the notional positions say what has been committed to
            the arguments, none of which holds or moves funds.
          </p>
        </div>
      </div>

      <div className="cjt-pool">
        <div className={dark ? "cj-dark cjt-pool-fig" : "cj-card cjt-pool-fig"}>
          <p className="cjt-pool-k">Deepest stored pool</p>
          {pool.deepest ? (
            <>
              <p className="cjt-pool-v cjt-tnum">
                {pool.deepest.reserveUsd === null
                  ? "no reserve stored"
                  : `$${Math.round(pool.deepest.reserveUsd).toLocaleString("en-US")}`}
              </p>
              <p className="cjt-pool-sub">{pool.deepest.poolName}</p>
              <p className="cjt-pool-line">
                24 h volume{" "}
                {pool.deepest.volume24hUsd === null
                  ? "not stored"
                  : `$${Math.round(pool.deepest.volume24hUsd).toLocaleString("en-US")}`}
              </p>
              <p className="cjt-pool-foot">
                On-chain data provided by GeckoTerminal, read{" "}
                {pool.deepest.retrievedAt ? isoDate(pool.deepest.retrievedAt) : "at an unrecorded time"}
              </p>
            </>
          ) : (
            <>
              <p className="cjt-pool-absent">no pool read is stored</p>
              <p className="cjt-pool-foot">
                {view.symbol} pool data is currently unavailable: {pool.absent}. The page prints no
                depth rather than a zero, because a zero would say the pool is empty while this is a
                pool nobody read.
              </p>
            </>
          )}
        </div>

        <div className="cj-card cjt-notional">
          <p className="cjt-pool-k">Notional positions on these Takes</p>
          {notional.total ? (
            <>
              <p className="cjt-pool-v cjt-tnum">
                {notional.total}
                <span className="cjt-unit">USDC</span>
              </p>
              <p className="cjt-pool-line">
                YES {notional.yes}, NO {notional.no}
              </p>
              <p className="cjt-pool-foot">{notional.note}</p>
              <p className="cjt-notional-label cjt-mono">{notional.label}</p>
              <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={view.next.poolHref}>
                {view.next.poolLabel}
              </Link>
            </>
          ) : (
            <>
              <p className="cjt-pool-absent">no position is attached</p>
              <p className="cjt-pool-foot">{notional.note}.</p>
              <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={view.next.poolHref}>
                {view.next.poolLabel}
              </Link>
            </>
          )}
        </div>
      </div>

      {pool.others.length > 0 ? (
        <p className="cjt-note">
          Deeper shows the deepest of {pool.others.length + 1} stored pools for this token:{" "}
          {pool.others.map((p) => `${p.poolName}${p.reserveUsd === null ? "" : ` at $${Math.round(p.reserveUsd).toLocaleString("en-US")}`}`).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- wrapper */

function WrapperSection({ view }: { view: TokenPageView }) {
  const wrapper = view.wrapper;
  if (!wrapper) return null;

  return (
    <section className="cjt-sec" id="wrappers">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Wrappers over {wrapper.underlying ?? "the same equity"}</h2>
          <p className="cj-lede">
            More than one issuer wraps this equity on Solana. Both tokens are claims on the same
            shares, so the gap between their prices is a fact about the wrappers, not a second opinion
            about the company.
          </p>
        </div>
      </div>

      <div className="cj-card cjt-wrapper">
        <table className="cjt-table">
          <caption className="cja-sr">Stored prices for each wrapper over the same equity</caption>
          <thead>
            <tr>
              <th scope="col">Wrapper</th>
              <th scope="col">Stored price</th>
              <th scope="col">Against {wrapper.self.symbol}</th>
              <th scope="col">Read</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{wrapper.self.symbol}</th>
              <td className="cjt-tnum">${wrapper.self.priceUsd.toFixed(2)}</td>
              <td className="cjt-absent">the reference row</td>
              <td className="cjt-mono">{isoDate(wrapper.self.readAt)}</td>
            </tr>
            {wrapper.siblings.map((s) => (
              <tr key={s.symbol}>
                <th scope="row">{s.symbol}</th>
                <td className="cjt-tnum">${s.priceUsd.toFixed(2)}</td>
                <td className="cjt-tnum">
                  {s.basisPct === null ? "not comparable" : pct(s.basisPct)}
                </td>
                <td className="cjt-mono">{isoDate(s.readAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {wrapper.siblings.map((s) => (
          <p className="cjt-wrapper-sentence" key={`${s.symbol}-sentence`}>
            {s.sentence}
          </p>
        ))}
        <p className="cjt-wrapper-note">{wrapper.note}</p>
        {wrapper.timingNote ? <p className="cjt-wrapper-note">{wrapper.timingNote}</p> : null}
        <p className="cjt-wrapper-note cjt-mono">a basis between two issuers is not a share price</p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ about */

function AboutSection({ view }: { view: TokenPageView }) {
  const profile = view.about.profile;
  return (
    <section className="cjt-sec" id="about">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>About {view.symbol}</h2>
          <p className="cj-lede">
            What this token is, from the record the app holds: its mint and network, the equity it
            wraps where it wraps one, and the provider profile when one is cached.
          </p>
        </div>
      </div>

      <div className="cjt-about">
        <dl className="cj-card cjt-facts">
          {view.about.facts.map((fact) => (
            <div className="cjt-fact" key={fact.label}>
              <dt>{fact.label}</dt>
              <dd className={fact.label === "Mint" ? "cjt-mono cjt-break" : ""}>{fact.value}</dd>
            </div>
          ))}
        </dl>

        <div className="cj-card cjt-profile">
          {profile ? (
            <>
              <p className="cjt-pool-k">{profile.provider} profile</p>
              {profile.description ? (
                /* The provider's own words, quoted rather than paraphrased and
                   marked with `data-provider-quote` so `lib/copy-guard.ts` can
                   exclude them from our style rule: editing a vendor's sentence
                   to match our punctuation would misquote it. */
                <blockquote className="cjt-profile-text" data-provider-quote="coingecko">
                  {profile.description}
                  <cite className="cjt-profile-cite">quoted from the {profile.provider} profile</cite>
                </blockquote>
              ) : null}
              <dl className="cjt-facts cjt-facts-in">
                <div className="cjt-fact">
                  <dt>Genesis</dt>
                  <dd>{profile.genesis}</dd>
                </div>
                <div className="cjt-fact">
                  <dt>Circulating supply</dt>
                  <dd className="cjt-tnum">{profile.supply}</dd>
                </div>
                <div className="cjt-fact">
                  <dt>Market cap rank</dt>
                  <dd className="cjt-tnum">{profile.rank}</dd>
                </div>
              </dl>
              {profile.links.length > 0 ? (
                <p className="cjt-profile-links">
                  {profile.links.map((link, idx) => (
                    <span key={`${link.href}-${idx}`}>
                      <a href={link.href} target="_blank" rel="noreferrer noopener">
                        {link.label}
                      </a>
                    </span>
                  ))}
                </p>
              ) : null}
              <p className="cjt-src">
                read {isoDate(profile.readAt)}
                {profile.observedAt ? `, provider updated ${isoDate(profile.observedAt)}` : ""}
              </p>
            </>
          ) : (
            <>
              <p className="cjt-pool-k">Provider profile</p>
              <p className="cjt-pool-absent">no profile is cached</p>
              <p className="cjt-pool-foot">
                Provider metadata for {view.symbol} has not been cached, so this block has no
                description, supply or links to print. The facts beside it come from the token row
                itself, which is why they are still here.
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- discussion */

function DiscussionSection({ view, nowMs }: { view: TokenPageView; nowMs: number }) {
  const { rows, count } = view.discussion;
  return (
    <section className="cjt-sec" id="discussion">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Discussion</h2>
          <p className="cj-lede">
            A challenge names a specific objection to a Take. It is not a vote and does not lower the
            Take&apos;s standing: the objection sits beside the argument it answers, one level deep,
            with the author&apos;s reply when there is one.
          </p>
        </div>
      </div>

      {count === 0 ? (
        <div className="cj-card cjt-void">
          <h3>No challenge is on record for {view.symbol}.</h3>
          <p>
            Nobody has objected to a Take on this token yet. An objection is written against a
            specific Take, so the action lives on the Take you disagree with.
          </p>
        </div>
      ) : (
        <ul className="cjt-disc">
          {rows.map((row) => (
            <li className="cj-card cjt-disc-row" key={row.id}>
              <p className="cjt-disc-meta">
                {row.authorLabel}, {relativeTime(row.at, nowMs)}, on{" "}
                <Link href={`/take/${row.takeId}`}>{row.takeTitle}</Link>
                {row.evidence > 0
                  ? `, ${row.evidence} evidence ${row.evidence === 1 ? "reference" : "references"}`
                  : ""}
              </p>
              <p className="cjt-disc-body">{row.body}</p>
              {row.response ? (
                <p className="cjt-disc-reply">
                  <span className="cjt-disc-reply-k">author reply</span> {row.response}
                  {row.respondedBy ? <span className="cjt-disc-reply-w"> {row.respondedBy}</span> : null}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------- next */

function NextSection({ view, devnetTrade }: { view: TokenPageView; devnetTrade: boolean }) {
  return (
    <section className="cjt-sec" id="next">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Where to go next</h2>
          <p className="cj-lede">
            Adding an argument is the action this page exists to serve. The other way out is the Take
            that has drawn the most attention so far.
          </p>
        </div>
      </div>

      <div className="cjt-next">
        <p className="cjt-next-copy">
          {view.next.readTake
            ? `The Take carrying the most attention on ${view.symbol} is “${view.next.readTake.title}”. Attention is not accuracy: read the challenges on it before you agree.`
            : `No Take is on record for ${view.symbol} yet, so writing one is the action that starts it.`}
        </p>
        <div className="cja-entry-actions">
          <Link className="cj-btn cj-btn-primary" href={view.next.publish}>
            Write a Take on {view.symbol}
          </Link>
          {view.next.readTake ? (
            <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={`/take/${view.next.readTake.id}`}>
              Read the most discussed Take
            </Link>
          ) : null}
        </div>
      </div>

      <div className={devnetTrade ? "cj-dark cjt-trade" : "cj-card cjt-trade"}>
        <h3 className="cjt-trade-h">Spot trade</h3>
        {devnetTrade ? (
          <>
            <p className="cjt-trade-copy">
              A spot swap on Solana devnet against a live pool. Test tokens only, so no real funds
              move. Buy and Sell are spot swaps only and no wallet is ever signed on your behalf.
            </p>
            <SwapPanel takeId={null} takeTitle={null} initialSide="buy" prefill={null} />
          </>
        ) : (
          <>
            <p className="cjt-trade-copy">
              This build executes swaps on Solana devnet against one live pool, so there is no route
              to market from {view.symbol} on mainnet yet, and this page does not pretend there is
              one. A paper position can be recorded on any Take, and the devnet venue is open.
            </p>
            <div className="cja-entry-actions">
              <Link
                className="cj-btn cj-btn-ghost cja-btn-sm"
                href={`/token/solana-devnet/${TEST_MINT_ADDRESS}`}
              >
                Open the devnet venue
              </Link>
              {view.next.readTake ? (
                <Link
                  className="cj-btn cj-btn-ghost cja-btn-sm"
                  href={`/take/${view.next.readTake.id}#paper`}
                >
                  Record a paper position on a Take
                </Link>
              ) : null}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
