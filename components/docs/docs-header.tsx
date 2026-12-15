import Link from "next/link";
import { DocsSearch } from "./docs-search";
import type { SearchChunk } from "@/lib/docs/types";

/**
 * The docs header.
 *
 * Four control groups: the wordmark, the search, the way back into the app, and
 * the status chip. The chip says `Devnet` because that is what the attestation
 * program and the swap route are on; a docs site carrying a version badge it
 * cannot support would be the same failure as a stale price.
 */
export function DocsHeader({ index }: { index: SearchChunk[] }) {
  return (
    <header className="docs-header">
      <div className="docs-header-in">
        <Link href="/docs" className="docs-brand">
          <span className="cj-mark" aria-hidden="true" />
          <span className="docs-brand-word">
            Token Commons <em>docs</em>
          </span>
        </Link>

        <DocsSearch index={index} />

        <div className="docs-header-links">
          <Link href="/docs/api" className="docs-link">
            API
          </Link>
          <Link href="/tokens" className="docs-link">
            Open the app
          </Link>
          <span className="docs-chip">
            <i aria-hidden="true" />
            Devnet
          </span>
        </div>
      </div>
    </header>
  );
}
