import Link from "next/link";

/**
 * What a reader sees when the URL holds no record.
 *
 * Kept apart from `app/not-found.tsx` so it can be rendered in a test without
 * pulling the shell's stylesheet through Node, and so the copy has exactly one
 * home: the route wraps this in the shell, and nothing else repeats the words.
 *
 * The copy names the two addressing rules the product actually uses, because
 * those are the two ways a URL is wrong here: a token is addressed by network
 * and mint (never by ticker), and a Take by its own id. It does not guess which
 * of the two the reader wanted.
 */
export function NotFoundBody() {
  return (
    <div className="cj-card cja-void">
      <p className="cj-eyebrow">Nothing at this address</p>
      <h1>No record is stored for this URL.</h1>
      <p>
        Nothing was found for the address in this link, so there is no token, Take, pool or
        evaluation to show. This is an absence, not a page that failed to load. Two things make a URL
        wrong here: a token is addressed by its network and mint rather than its ticker, and a Take is
        addressed by its own id.
      </p>
      <p className="cja-void-foot cja-mono">
        check the mint and the network segment, or check the Take id
      </p>
      <div className="cja-void-actions">
        <Link className="cj-btn cj-btn-primary" href="/tokens">
          Search the tokens we track
        </Link>
        <Link className="cj-btn cj-btn-ghost" href="/new">
          Write a Take instead
        </Link>
      </div>
    </div>
  );
}
