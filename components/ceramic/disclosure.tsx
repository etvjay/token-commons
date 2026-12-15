/**
 * A named disclosure.
 *
 * Native `details`, so it opens without JavaScript and its contents are in the
 * HTML a request returns. That matters for two reasons: a reader who never opens
 * it still gets the text in the page source and in the accessibility tree, and
 * the guard tests can read what is behind it.
 *
 * The summary states what is behind it and how much, because a toggle labelled
 * "More" tells a reader nothing about whether opening it is worth the tap.
 */
export function Disclosure({
  summary,
  count,
  children,
  open = false,
  id,
}: {
  summary: string;
  count?: string;
  children: React.ReactNode;
  open?: boolean;
  /** An anchor a link can land on. The fold itself is the target, not its body. */
  id?: string;
}) {
  return (
    <details className="cja-disclosure" id={id} open={open}>
      <summary className="cja-disclosure-summary">
        <span className="cja-disclosure-label">{summary}</span>
        {count ? <span className="cja-disclosure-count">{count}</span> : null}
        <span className="cja-disclosure-sign" aria-hidden="true" />
      </summary>
      <div className="cja-disclosure-body">{children}</div>
    </details>
  );
}
