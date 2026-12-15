import { relativeTime } from "@/lib/format";

/**
 * The page a reader gets when a moderator has hidden an item.
 *
 * It says the item exists, who wrote it, when it was hidden and why, and that
 * nothing was deleted. It does not show the content: that is what a takedown
 * means. The author's name stays on the record deliberately, because hiding a
 * claim is not the same as erasing who made it, and a reversible act should not
 * look like a permanent one.
 */
export function HiddenItem({
  kind,
  author,
  hiddenAt,
  reason,
  nowMs,
  context,
}: {
  kind: "Take" | "challenge" | "account";
  author: string;
  hiddenAt: string;
  reason: string;
  nowMs: number;
  context?: string;
}) {
  return (
    <div className="cjt cjtk">
      <header className="cjtk-head">
        <p className="cj-eyebrow">Hidden by a moderator</p>
        <h1>This {kind} is not being shown.</h1>
        <p className="cj-lede cjtk-lede">
          A moderator hid this {kind} from the public record {relativeTime(hiddenAt, nowMs)}. The
          content is withheld, but nothing was deleted: the row, its author and this notice stay in
          the record, and the decision can be reversed.
        </p>

        <div className="cjtk-hidden cjtk-hidden-page">
          <p className="cjtk-hidden-k">Reason on the record</p>
          <p className="cjtk-hidden-body">{reason}</p>
          <p className="cjtk-hidden-note">
            {context ? `${context} ` : ""}
            Written by {author}. Hidden {relativeTime(hiddenAt, nowMs)}.
          </p>
        </div>
      </header>
    </div>
  );
}
