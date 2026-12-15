import Link from "next/link";
import { AppShell } from "@/components/ceramic/app-shell";

/**
 * The token route's 404.
 *
 * Next's default page says "This page could not be found", which tells a reader
 * nothing about why. A token page is addressed by network and mint, so the two
 * ways to arrive here are an address that is not stored and a mint read on the
 * wrong network. The message names both, and it refuses the one shortcut that
 * would be wrong: resolving by ticker, because a ticker is not an identifier.
 */
export default function TokenNotFound() {
  return (
    <AppShell current="/token">
      <div className="cja-void">
        <p className="cj-eyebrow">No token at this address</p>
        <h1>This network and mint hold no token on record.</h1>
        <p>
          A token page is addressed by its network and mint, not by its ticker, because two tokens can
          share a ticker and one token can be read on two networks. Nothing is stored for the pair in
          this URL, so there is no market read, no Take and no pool to show. This is the absence, not
          a page that failed to load.
        </p>
        <p className="cja-void-foot cja-mono">
          check the mint address, and check that the network segment matches it
        </p>
        <Link className="cj-btn cj-btn-primary" href="/tokens">
          Search the tokens we track
        </Link>
      </div>
    </AppShell>
  );
}
