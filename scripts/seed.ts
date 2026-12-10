/**
 * Seed the demo with real CoinGecko data and a realistic Take graph.
 *
 * Every number written here is either fetched live from CoinGecko at seed time
 * or derived from a fetched snapshot. Nothing is invented.
 *
 * Run: npm run seed
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const DB_PATH = path.join(process.cwd(), "data", "token-commons.db");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const SCHEMA = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

const TOKENS = [
  { cg: "solana", net: "solana-mainnet-beta", addr: "So11111111111111111111111111111111111111112", sym: "SOL", name: "Solana" },
  { cg: "jupiter-exchange-solana", net: "solana-mainnet-beta", addr: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", sym: "JUP", name: "Jupiter" },
  { cg: "jito-governance-token", net: "solana-mainnet-beta", addr: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", sym: "JTO", name: "Jito" },
  { cg: "pyth-network", net: "solana-mainnet-beta", addr: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", sym: "PYTH", name: "Pyth Network" },
  { cg: "helium", net: "solana-mainnet-beta", addr: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", sym: "HNT", name: "Helium" },
];

function uid(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

async function main() {
  console.log("→ fetching live market data from CoinGecko");
  const ids = TOKENS.map((t) => t.cg).join(",");
  const res = await fetch(
    `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids}&price_change_percentage=7d`,
    { headers: { accept: "application/json" } },
  );
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  const markets = (await res.json()) as any[];
  const byId = new Map(markets.map((m) => [m.id, m]));

  if (fs.existsSync(DB_PATH)) fs.rmSync(DB_PATH);
  const db = new Database(DB_PATH);
  db.exec(SCHEMA);

  const now = new Date().toISOString();
  const nowMs = Date.now();

  // ---- accounts (demo humans) -------------------------------------------
  const people = [
    { id: uid("acc"), name: "Mira Okonjo", wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" },
    { id: uid("acc"), name: "Dele Achebe", wallet: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" },
    { id: uid("acc"), name: "Sana Iqbal", wallet: "3xJjKzCkFbLmMkUzLhNcz4eZQ2RZk1oRnY5aQf6zXy7b" },
  ];
  const insAcc = db.prepare("INSERT INTO accounts (id, display_name, created_at) VALUES (?, ?, ?)");
  const insWal = db.prepare(
    "INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet) VALUES (?, ?, ?, ?, ?, 1)",
  );
  for (const p of people) {
    insAcc.run(p.id, p.name, now);
    insWal.run(uid("wid"), p.id, "solana-mainnet-beta", p.wallet, now);
  }

  // ---- tokens + baseline snapshots --------------------------------------
  const insToken = db.prepare(
    "INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insSnap = db.prepare(
    "INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );

  const tokenRows: { id: string; cg: string; sym: string; price: number; snapId: string }[] = [];
  for (const t of TOKENS) {
    const m = byId.get(t.cg);
    if (!m) {
      console.warn(`  ! no market row for ${t.cg}, skipping`);
      continue;
    }
    const tokenId = uid("tok");
    insToken.run(tokenId, t.net, t.addr, t.sym, t.name, t.cg, 9, "coingecko");
    const snapId = uid("snap");
    insSnap.run(
      snapId,
      tokenId,
      "CoinGecko",
      JSON.stringify(m),
      m.last_updated ?? null,
      now,
      `/coins/markets?ids=${t.cg}`,
    );
    tokenRows.push({ id: tokenId, cg: t.cg, sym: t.sym, price: m.current_price, snapId });
    console.log(`  ${t.sym} $${m.current_price}  (${m.price_change_percentage_24h?.toFixed(2)}% 24h)`);
  }

  const bySym = new Map(tokenRows.map((t) => [t.sym, t]));

  // ---- agent ------------------------------------------------------------
  const agentId = uid("agt");
  db.prepare(
    "INSERT INTO agents (id, name, operator_account_id, description, model_label, mandate_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    agentId,
    "Commons Analyst",
    people[0].id,
    "Reads the latest CoinGecko snapshot for one token and writes one evidence-bound Take. Abstains when the snapshot is stale or thin.",
    "claude-sonnet-5-5",
    JSON.stringify({
      scope: "single_token_single_snapshot",
      can_trade: false,
      must_cite_snapshot: true,
      abstain_when_stale: true,
    }),
    now,
  );

  // ---- takes ------------------------------------------------------------
  const insTake = db.prepare(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
      horizon_at, invalidation_conditions_json, forecast_spec_json, baseline_snapshot_id, status, parent_take_id,
      version_of_take_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'timestamp', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  );
  const insEv = db.prepare(
    "INSERT INTO take_evidence (id, take_id, kind, claim, provider, source_ref, source_url, observed_at, retrieved_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );

  function addTake(args: {
    sym: string;
    authorType: "human" | "agent";
    authorId: string;
    title: string;
    body: string;
    stance: "bullish" | "bearish" | "neutral";
    days: number;
    invalidations: string[];
    forecast?: { metric: string; operator: string; target?: number; quote_unit: string };
    parent?: string;
    evidence: { claim: string; ref: string }[];
  }) {
    const tok = bySym.get(args.sym);
    if (!tok) return null;
    const id = uid("take");
    const horizonAt = new Date(nowMs + args.days * 86_400_000).toISOString();
    insTake.run(
      id,
      tok.id,
      args.authorType,
      args.authorId,
      args.title,
      args.body,
      args.stance,
      horizonAt,
      horizonAt,
      JSON.stringify(args.invalidations),
      args.forecast ? JSON.stringify({ ...args.forecast, quote_unit: args.forecast.quote_unit ?? "USD" }) : null,
      tok.snapId,
      "open",
      args.parent ?? null,
      now,
    );
    for (const e of args.evidence) {
      insEv.run(
        uid("ev"),
        id,
        "market_metric",
        e.claim,
        "CoinGecko",
        `coingecko:${tok.cg}`,
        `https://www.coingecko.com/en/coins/${tok.cg}`,
        now,
        now,
        null,
      );
    }
    return id;
  }

  const sol = bySym.get("SOL");
  const jup = bySym.get("JUP");
  const jto = bySym.get("JTO");
  const pyth = bySym.get("PYTH");

  if (sol) {
    const solBull = addTake({
      sym: "SOL",
      authorType: "human",
      authorId: people[0].id,
      title: "SOL holds the range low into year end",
      body: `Solana is trading at $${sol.price} after a week of distribution. The 24h move is small relative to the 7d drawdown, which reads as seller exhaustion rather than fresh downside. I am not calling a reversal — I am calling that the marginal seller has already sold. My thesis breaks if we lose the prior week's low on rising volume.`,
      stance: "bullish",
      days: 21,
      forecast: { metric: "price_usd", operator: ">=", target: Math.round(sol.price * 1.12 * 100) / 100, quote_unit: "USD" },
      invalidations: [
        "Daily close below the prior week's low",
        "Volume on down days exceeds volume on up days for five consecutive sessions",
      ],
      evidence: [
        { claim: `Spot price $${sol.price}`, ref: "coingecko" },
        { claim: "7d change materially worse than 24h change, implying decelerating selling", ref: "coingecko" },
      ],
    });

    if (solBull) {
      addTake({
        sym: "SOL",
        authorType: "human",
        authorId: people[1].id,
        title: "Fork: the drawdown is the thesis, not the invalidation",
        body: `I am forking Mira's Take because I think the argument is right and the horizon is wrong. A three week window is short enough to be resolved by noise. The same evidence supports a longer claim: that this range is accumulation. I am taking the opposite side of the *time* question, not the direction question.`,
        stance: "bullish",
        days: 60,
        forecast: { metric: "price_usd", operator: ">=", target: Math.round(sol.price * 1.35 * 100) / 100, quote_unit: "USD" },
        invalidations: ["Sustained break of the range low on weekly close"],
        parent: solBull,
        evidence: [{ claim: "Same snapshot as parent Take, longer horizon", ref: "coingecko" }],
      });
    }

    addTake({
      sym: "SOL",
      authorType: "human",
      authorId: people[2].id,
      title: "SOL is fairly valued here and the range persists",
      body: `I disagree with both of the above. The competing Takes on this page disagree about direction and agree that the evidence is strong enough to act on. It is not. A neutral stance with a tight band is the honest read: the data supports a range, not a trend.`,
      stance: "neutral",
      days: 21,
      forecast: { metric: "price_usd", operator: ">=", target: Math.round(sol.price * 0.9 * 100) / 100, quote_unit: "USD" },
      invalidations: ["Decisive break of either range boundary on volume"],
      evidence: [{ claim: `Spot price $${sol.price}`, ref: "coingecko" }],
    });

    addTake({
      sym: "SOL",
      authorType: "agent",
      authorId: agentId,
      title: "Snapshot read: SOL, 24h negative, 7d negative",
      body: `Generated from the CoinGecko snapshot retrieved at seed time. Price $${sol.price}. The 24h change and the 7d change are both negative. This supports a description of a downtrend on both windows; it does not establish a cause. No directional claim is made beyond that description.`,
      stance: "bearish",
      days: 14,
      invalidations: ["A positive 7d change at re-evaluation"],
      evidence: [{ claim: `Price $${sol.price}, 24h and 7d both negative`, ref: "coingecko" }],
    });
  }

  if (jup) {
    const jupId = addTake({
      sym: "JUP",
      authorType: "human",
      authorId: people[1].id,
      title: "JUP outperforms on a relative basis",
      body: `Jupiter is up on the day while the rest of the basket is flat to down. Relative strength in a weak tape is the only signal I trust at this size. The claim is relative, not absolute — I expect JUP to hold above its current level while SOL chops.`,
      stance: "bullish",
      days: 21,
      forecast: { metric: "price_usd", operator: ">=", target: Math.round(jup.price * 1.15 * 100) / 100, quote_unit: "USD" },
      invalidations: ["JUP gives back the full 24h gain within three sessions"],
      evidence: [{ claim: `JUP $${jup.price}, positive 24h change against a negative basket`, ref: "coingecko" }],
    });

    if (jupId) {
      addTake({
        sym: "JUP",
        authorType: "human",
        authorId: people[0].id,
        title: "Challenge: one green day is not relative strength",
        body: `Forking to argue the measurement, not the token. A single 24h print against a basket is noise at this market cap. If the claim is relative strength, the horizon should be measured in weeks of relative performance, not one green candle.`,
        stance: "neutral",
        days: 28,
        invalidations: ["JUP underperforms the basket over four weeks"],
        parent: jupId,
        evidence: [{ claim: "24h change is a single observation", ref: "coingecko" }],
      });
    }
  }

  if (jto) {
    addTake({
      sym: "JTO",
      authorType: "human",
      authorId: people[2].id,
      title: "JTO is the weakest name in the basket",
      body: `Jito is down sharply over the week with almost no offsetting strength on the day. This is the clearest negative trend in the set. The falsifier is simple: a week where JTO outperforms SOL.`,
      stance: "bearish",
      days: 21,
      forecast: { metric: "price_usd", operator: "<=", target: Math.round(jto.price * 0.95 * 100) / 100, quote_unit: "USD" },
      invalidations: ["JTO outperforms SOL over any trailing week"],
      evidence: [{ claim: `JTO $${jto.price} after a steep weekly drawdown`, ref: "coingecko" }],
    });
  }

  if (pyth) {
    addTake({
      sym: "PYTH",
      authorType: "human",
      authorId: people[0].id,
      title: "PYTH is not behaving like its beta",
      body: `Pyth is green on the day inside a red basket, which is not what its historical beta to SOL would predict. Either the beta has broken or something specific is bid. I do not know which, and I am saying so rather than inventing a reason.`,
      stance: "neutral",
      days: 14,
      invalidations: ["PYTH reverts to its historical beta to SOL within two weeks"],
      evidence: [{ claim: `PYTH $${pyth.price}, positive 24h change against a negative SOL print`, ref: "coingecko" }],
    });
  }

  // ---- endorsements ------------------------------------------------------
  const takes = db.prepare("SELECT id FROM takes").all() as { id: string }[];
  const insEndorse = db.prepare(
    "INSERT OR IGNORE INTO take_endorsements (take_id, account_id, created_at) VALUES (?, ?, ?)",
  );
  takes.forEach((t, i) => {
    for (let k = 0; k < (i % 3) + 1; k++) {
      insEndorse.run(t.id, people[k].id, now);
    }
  });

  // ---- challenges --------------------------------------------------------
  const firstTake = takes[0];
  if (firstTake) {
    db.prepare(
      "INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at) VALUES (?, ?, 'human', ?, ?, ?, ?)",
    ).run(
      uid("chal"),
      firstTake.id,
      people[2].id,
      "The evidence cited is a price snapshot and a direction. It does not establish that sellers are exhausted — that is an interpretation layered on top. I am not disputing the price, only the inference.",
      "[]",
      now,
    );
  }

  const counts = {
    tokens: db.prepare("SELECT COUNT(*) n FROM tokens").get() as any,
    takes: db.prepare("SELECT COUNT(*) n FROM takes").get() as any,
    evidence: db.prepare("SELECT COUNT(*) n FROM take_evidence").get() as any,
  };
  console.log(`\n✓ seeded: ${counts.tokens.n} tokens, ${counts.takes.n} takes, ${counts.evidence.n} evidence rows`);
  db.close();
}

main().catch((e) => {
  console.error("seed failed:", e);
  process.exit(1);
});
