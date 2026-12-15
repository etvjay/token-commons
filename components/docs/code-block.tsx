"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A code block with its language and a copy control.
 *
 * The copy control is the only interactive part, so it is the only client
 * component in the article. It announces the outcome politely, and it says so
 * when the clipboard is unavailable rather than failing silently: a copy button
 * that does nothing is worse than no copy button.
 */
export function CodeBlock({
  code,
  lang,
  label,
  collapsed = false,
}: {
  code: string;
  lang: string;
  label?: string;
  collapsed?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2200);
  }

  const body = (
    <div className="d-code-body">
      <button
        type="button"
        className="d-code-copy"
        onClick={copy}
        aria-label={`Copy this ${lang} sample`}
        data-state={state}
      >
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
      </button>
      <pre className="d-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );

  return (
    <figure className="d-code">
      <figcaption className="d-code-bar">
        <span className="d-code-lang">{lang}</span>
        {label ? <span className="d-code-label">{label}</span> : null}
      </figcaption>
      {collapsed ? <details className="d-code-fold">{body}</details> : body}
      <span className="d-sr" role="status" aria-live="polite">
        {state === "copied" ? "Copied to the clipboard" : state === "failed" ? "The clipboard is not available" : ""}
      </span>
    </figure>
  );
}
