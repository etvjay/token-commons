/**
 * Reading a server-rendered page as the text a person sees.
 *
 * React does not ship the sentence you wrote in JSX as one string. A value
 * interpolated next to literal text becomes its own text node with an empty
 * comment between them, so `About {symbol}` renders as
 *
 *     <h2 class="…">About <!-- -->JUP</h2>
 *
 * A regex run against the raw response therefore reads markup, class names and
 * the RSC flight payload (which repeats every string as JavaScript) rather than
 * the sentence on the screen — so `/About JUP/` never matches a heading that is
 * plainly there. Every page criterion in run.mjs reads through here instead, so
 * a pass means the words are on the page and a fail means they are not.
 *
 * Rules, in order:
 *   1. drop <script>/<style>/<template> bodies — the flight payload is not on the
 *      screen;
 *   2. drop HTML comments, React's `<!-- -->` separators included, so text split
 *      across nodes rejoins into the one sentence it renders as;
 *   3. every tag becomes a space: the browser separates these elements visually
 *      (chips, rows, headings) even where the markup carries no whitespace;
 *   4. decode character references, collapse whitespace.
 */

const DROPPED_BODIES = /<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENTS = /<!--[\s\S]*?-->/g;
const TAGS = /<\/?[a-z][^>]*>/gi;

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  ldquo: "\u201c", rdquo: "\u201d", lsquo: "\u2018", rsquo: "\u2019",
  mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", middot: "\u00b7",
  rarr: "\u2192", larr: "\u2190", times: "\u00d7", copy: "\u00a9",
};

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/** The visible text of an HTML document, whitespace-normalised. */
export function visibleText(html) {
  const stripped = String(html ?? "")
    .replace(DROPPED_BODIES, " ")
    .replace(COMMENTS, "")
    .replace(TAGS, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}

/**
 * A stream row, read the way it is laid out: the relative timestamp, then the
 * row's kind badge. `StreamRow` renders exactly this order for every kind, so a
 * match means a row of that kind is on the page — not that the word happens to
 * appear somewhere, in a class name or a footnote.
 */
const TIMELINE_ROW = /(?:just now|\b\d+\s*[smhdw]\s+ago)\s+(market|event|take|fork|challenge)\b/gi;

/** Which kind badges the page actually renders on timeline rows. */
export function timelineKinds(text) {
  const seen = new Set();
  for (const m of String(text ?? "").matchAll(TIMELINE_ROW)) seen.add(m[1].toLowerCase());
  return [...seen].sort();
}

/**
 * H2 — the token page renders one surface: about, a timeline across several
 * kinds, discussion, trade.
 *
 * Each region names something the surface puts on the screen: the About panel's
 * heading for this token, the stream's per-row kind badges, the Discussion rail's
 * heading, the trade panel's heading. `symbol` is the token the page is for.
 */
export function tokenPageRegions(html, symbol = "JUP") {
  const text = visibleText(html);
  const kinds = timelineKinds(text);
  return {
    about: new RegExp(`\\bAbout\\s+${symbol}\\b`, "i").test(text),
    timeline: /\bTimeline\b/.test(text),
    multiKind: ["market", "event", "take"].every((k) => kinds.includes(k)),
    discussion: /\bDiscussion\b/.test(text),
    trade: /\bSpot trade\b/i.test(text),
    kinds,
  };
}

/**
 * H3 — the Take page's regions. Same read, same reason: the headings sit next to
 * interpolated counts, so `Evidence <!-- -->(3)` is one sentence to a reader and
 * two text nodes in the response.
 */
export function takePageRegions(html) {
  const text = visibleText(html);
  return {
    thesis: /\bObserved since publication\b/i.test(text),
    evidence: /\bEvidence\b/.test(text),
    invalidation: /\bInvalidation\b/.test(text),
    challenges: /\bChallenges\b/.test(text),
    forks: /\bForks\b/.test(text),
    trade: /\bTrade this Take\b/.test(text),
  };
}
