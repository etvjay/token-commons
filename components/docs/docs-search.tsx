"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { searchDocs, type SearchHit } from "@/lib/docs/search";
import type { SearchChunk } from "@/lib/docs/types";

/**
 * Search, scoped to the documentation.
 *
 * The index is passed in from the server as plain data, so the box works on the
 * first keystroke without fetching and cannot return anything outside `/docs`.
 * Pressing `/` focuses it from anywhere on the page; Escape clears it.
 */
export function DocsSearch({ index }: { index: SearchChunk[] }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;
      if (event.key === "/" && !typing) {
        event.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
      if (event.key === "Escape") {
        setQuery("");
        setOpen(false);
        input.current?.blur();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hits = query.trim().length > 1 ? searchDocs(query, index) : [];

  function onInput(value: string) {
    setQuery(value);
    setOpen(true);
    setActive(0);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, Math.max(hits.length - 1, 0)));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    }
    if (event.key === "Enter" && hits[active]) {
      event.preventDefault();
      window.location.assign(hits[active].href);
    }
  }

  return (
    <div className="docs-search" role="search">
      <label className="d-sr" htmlFor="docs-search-input">
        Search the documentation
      </label>
      <input
        ref={input}
        id="docs-search-input"
        className="docs-search-input"
        type="search"
        value={query}
        onChange={(event) => onInput(event.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Search the docs"
        autoComplete="off"
        spellCheck={false}
        aria-expanded={open && hits.length > 0}
        aria-controls={listId}
      />
      <kbd className="docs-search-kbd" aria-hidden="true">
        /
      </kbd>
      {open && query.trim().length > 1 ? (
        <div className="docs-search-results" id={listId} role="listbox" aria-label="Documentation results">
          {hits.length === 0 ? (
            <p className="docs-search-empty">
              No page matches “{query.trim()}”. This box searches the docs only, not the token feed.
            </p>
          ) : (
            <ul>
              {hits.map((hit, index) => (
                <li key={hit.href}>
                  <Link
                    href={hit.href}
                    className="docs-search-hit"
                    role="option"
                    aria-selected={index === active}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => setOpen(false)}
                  >
                    <span className="docs-search-where">
                      {hit.section}
                      {hit.heading ? ` · ${hit.heading}` : ""}
                    </span>
                    <span className="docs-search-title">{hit.pageTitle}</span>
                    <span className="docs-search-text">{hit.excerpt}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export type { SearchHit };
