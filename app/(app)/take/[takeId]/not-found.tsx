import Link from "next/link";
import { AppShell } from "@/components/ceramic/app-shell";

/**
 * The Take route's 404.
 *
 * A Take is addressed by an id, and this page names the only two reasons a
 * reader can arrive with a URL whose Take is not here: the id was mistyped, or
 * it was never published. It does not silently fall back to the token page,
 * because a reader looking for a specific argument needs to know the argument
 * is not on record.
 */
export default function TakeNotFound() {
  return (
    <AppShell current="/take">
      <div className="cja-void">
        <p className="cj-eyebrow">No Take at this address</p>
        <h1>This id holds no Take on record.</h1>
        <p>
          Takes are addressed by their own id. Nothing is stored under this one, so there is no
          claim, no evidence and no evaluation to show. This is the absence, not a page that failed
          to load.
        </p>
        <p className="cja-void-foot cja-mono">
          check the id, or find the argument from the token it was written about
        </p>
        <Link className="cj-btn cj-btn-primary" href="/tokens">
          Search the tokens we track
        </Link>
      </div>
    </AppShell>
  );
}
