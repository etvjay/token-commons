import type { ReactNode } from "react";
import { Disclosure } from "./disclosure";

/**
 * The gate: the screen that has to explain a policy before a reader acts.
 *
 * Five pages open with the same job. `/wallet`, `/new`, `/agent/new` and a
 * signed-out `/notifications` each have to say what a signature is for before
 * they offer one, and `/vault` has to say what the reserve does before it prints
 * a balance. Each of them said it in paragraphs, so each of them read like a
 * memo: four of them in a row is how a product starts to feel like terms and
 * conditions.
 *
 * So the shape is fixed and the words are not:
 *
 *   * one heading that states the rule,
 *   * one sentence saying what the screen is for,
 *   * three or four points of one line each, which is what a reader needs to
 *     decide whether to act,
 *   * one action,
 *   * and the rest behind a named disclosure, because nothing a reader needed
 *     before acting is allowed to be deleted. It moves.
 *
 * The disclosure is native `<details>`, so its contents are in the HTML a
 * request returns: a reader who never opens it still has the text in the page
 * source and the accessibility tree.
 */
export function Gate({
  heading,
  purpose,
  points,
  action,
  disclosure,
  level = 2,
}: {
  /** One line, stating the rule rather than naming the page. */
  heading: string;
  /** One sentence. The policy lives in `points` and `disclosure`, not here. */
  purpose: string;
  /** Three or four single-line points: what a reader must know before acting. */
  points: string[];
  /** The one thing this screen asks for. */
  action: ReactNode;
  /** The full policy, behind `Read the full disclosure`. */
  disclosure: ReactNode;
  /** `1` when the gate carries the page's only heading. */
  level?: 1 | 2;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <section className="cj-card cja-gate">
      <Heading className="cja-gate-h">{heading}</Heading>
      <p className="cja-gate-p">{purpose}</p>
      <ul className="cja-gate-points">
        {points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <div className="cja-gate-actions">{action}</div>
      <Disclosure summary="Read the full disclosure" count="the policy behind this screen">
        <div className="cja-gate-body">{disclosure}</div>
      </Disclosure>
    </section>
  );
}
