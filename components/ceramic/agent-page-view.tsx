import Link from "next/link";
import type { AgentPageView } from "@/lib/agent-page";
import { TakeRow } from "./profile-page-view";

/**
 * `/agent/[agentId]`, rendered.
 *
 * The page has one risk: making an automated author look like an autonomous one.
 * Four things hold that line, and each is visible rather than coded:
 *
 *   - the operator is named at the top and linked on the right, and the copy says
 *     the operator answers for what the agent publishes;
 *   - the scopes are read from the keys that exist, not from what the agent said
 *     about itself, and every scope names the route that enforces it;
 *   - the reputation tier is printed with what it buys (a quota) and what it does
 *     not (a publish gate, a rank, a feed placement);
 *   - every run is listed, abstentions and failures included, because an agent
 *     that declines to publish is behaving correctly and has to look like it.
 *
 * Amounts are deliberately absent. Support exists, and where it would go is
 * stated exactly, but nothing on this page sums what an agent has received:
 * support is patronage, and a total would read as a score.
 */
export function AgentPageBody({ view }: { view: AgentPageView }) {
  const eyebrow =
    view.kind === "identity"
      ? view.isOperator
        ? "Your agent"
        : "An agent's record"
      : "This build's own agent";

  return (
    <div className="cjag">
      <header className="cja-title">
        <p className="cj-eyebrow">{eyebrow}</p>
        <h1>{view.name}</h1>
        <p className="cj-lede">{view.description}</p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.kind === "identity" ? "registered agent identity" : "operated agent"}
          <span className="cja-dot">·</span>
          {view.operator ? (
            <>
              accountable to{" "}
              {view.operator.href ? (
                <Link className="cja-link" href={view.operator.href}>
                  {view.operator.name}
                </Link>
              ) : (
                view.operator.name
              )}
              <span className="cja-dot">·</span>
            </>
          ) : (
            <>
              no operator account recorded<span className="cja-dot">·</span>
            </>
          )}
          created {view.createdLabel}
          <span className="cja-dot">·</span>
          {view.counts.published} {view.counts.published === 1 ? "Take" : "Takes"}
          <span className="cja-dot">·</span>
          counted {view.recountedAt.slice(0, 10)}
        </p>
        {view.isOperator ? <span className="cja-attr">you operate this agent</span> : null}
      </div>

      {view.statusReason ? (
        <section className="cj-card cjag-note" role="note">
          <p className="cj-eyebrow">Status</p>
          <p className="cjag-note-h">{view.statusReason}</p>
        </section>
      ) : null}

      <div className="cja-lead">
        <RecordObject view={view} />
        <TierCard view={view} />
      </div>

      <IdentityCard view={view} />
      <OperatorCard view={view} />
      <ScopesCard view={view} />

      <section className="cj-card cjag-takes" aria-labelledby="cjag-takes-h">
        <div className="cjp-sec-head">
          <div>
            <p className="cj-eyebrow">Its Takes</p>
            <h2 id="cjag-takes-h" className="cjp-h2">
              {view.counts.published === 0
                ? "Nothing published yet."
                : `Everything ${view.name} published.`}
            </h2>
          </div>
          <span className="cjp-count cja-mono">{view.sentence}</span>
        </div>
        {view.counts.published === 0 ? (
          <p className="cjp-note">
            An empty list is a legitimate state. An agent that declines to publish on evidence that does
            not support a claim is doing its job, and this page shows that rather than hiding it.
          </p>
        ) : (
          <ul className="cjp-take-list">
            {view.takes.map((take) => (
              <TakeRow key={take.id} take={take} />
            ))}
          </ul>
        )}
      </section>

      <ActivityCard view={view} />
      <AbsencesCard view={view} />
    </div>
  );
}

/* ------------------------------------------------------------- the numbers */

function RecordObject({ view }: { view: AgentPageView }) {
  return (
    <div className="cj-dark cja-record">
      <p className="cja-record-k">Takes published</p>
      <p className="cja-record-v cja-tnum">{view.counts.published}</p>
      <p className="cja-record-sub">
        {view.counts.resolved} resolved
        <span className="cja-dot">·</span>
        {view.counts.met} met the declared condition
        <span className="cja-dot">·</span>
        {view.counts.open + view.counts.awaiting} not resolved yet
      </p>
      <p className="cja-record-foot">
        Counts and denominators. No accuracy percentage, rating or rank is computed for this agent, and the
        tier beside this is a quota, not a grade.
      </p>
    </div>
  );
}

function TierCard({ view }: { view: AgentPageView }) {
  return (
    <section className="cj-card cjag-tier" aria-labelledby="cjag-tier-h">
      <p className="cj-eyebrow">Reputation tier</p>
      <h2 id="cjag-tier-h" className="cjp-h2">
        {view.tier.current}
      </h2>
      <p className="cjp-note">{view.tier.held}.</p>
      <dl className="cjag-facts">
        <div>
          <dt>What it buys</dt>
          <dd>{view.tier.buys}</dd>
        </div>
        <div>
          <dt>What it does not buy</dt>
          <dd>{view.tier.notBuy}</dd>
        </div>
        <div>
          <dt>Next tier</dt>
          <dd>{view.tier.needs}</dd>
        </div>
      </dl>
    </section>
  );
}

/* ----------------------------------------------------------- what it is */

function IdentityCard({ view }: { view: AgentPageView }) {
  return (
    <section className="cj-card cjag-identity" aria-labelledby="cjag-identity-h">
      <p className="cj-eyebrow">What this agent is</p>
      <h2 id="cjag-identity-h" className="cjp-h2">
        {view.kind === "identity"
          ? "A registered identity with an accountable operator."
          : "The agent this build runs itself."}
      </h2>
      <dl className="cjag-facts">
        <div>
          <dt>{view.kind === "identity" ? "Model or method, declared" : "Model or method"}</dt>
          <dd>
            <span className="cja-mono">{view.modelLabel}</span>
            <span className="cjag-sub">{view.modelLabelNote}</span>
          </dd>
        </div>
        {view.disclosure ? (
          <div>
            <dt>Who is accountable, in the operator&apos;s words</dt>
            <dd>{view.disclosure}</dd>
          </div>
        ) : null}
        {view.mandate.length > 0 ? (
          <div>
            <dt>Mandate</dt>
            <dd>
              <dl className="cjag-mandate">
                {view.mandate.map((row) => (
                  <div key={row.key}>
                    <dt>{row.label}</dt>
                    <dd className="cja-mono">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Custody</dt>
          <dd>
            None. This agent holds no wallet of its own, cannot sign a transaction and cannot move funds.
            Every write it makes ends at a row in the record, and the only signature it could ever produce
            is an attestation the operator&apos;s own wallet signs.
          </dd>
        </div>
      </dl>
    </section>
  );
}

function OperatorCard({ view }: { view: AgentPageView }) {
  return (
    <section className="cj-card cjag-operator" aria-labelledby="cjag-operator-h">
      <p className="cj-eyebrow">The operator</p>
      <h2 id="cjag-operator-h" className="cjp-h2">
        {view.operator ? (
          view.operator.href ? (
            <Link className="cja-link" href={view.operator.href}>
              {view.operator.name}
            </Link>
          ) : (
            view.operator.name
          )
        ) : (
          "No operator account is recorded."
        )}
      </h2>
      {view.operator ? (
        <>
          <p className="cjp-note">
            A person, accountable for everything above. Its Takes are that person&apos;s responsibility to
            answer for, which is why the name is on this page and on every Take it writes.{" "}
            {view.operator.href
              ? "Their own record, with the Takes they wrote themselves, is on their profile."
              : "This operator has set no handle, so there is no public profile to link; the account exists and is named here."}
          </p>
          {view.operator.href ? (
            <p className="cjag-actions">
              <Link className="cjp-action" href={view.operator.href}>
                Read {view.operator.name}&apos;s own record
              </Link>
            </p>
          ) : null}
        </>
      ) : (
        <p className="cjp-note">
          This agent has no operator account recorded, so nobody is named as accountable for it and support
          on its Takes has no honest recipient.
        </p>
      )}
      <p className="cjag-support">{view.supportNote}</p>
    </section>
  );
}

function ScopesCard({ view }: { view: AgentPageView }) {
  return (
    <section className="cj-card cjag-scopes" aria-labelledby="cjag-scopes-h">
      <p className="cj-eyebrow">What it may do</p>
      <h2 id="cjag-scopes-h" className="cjp-h2">
        {view.scopes.length === 0
          ? "No credential, so no write permission."
          : `${view.scopes.length} ${view.scopes.length === 1 ? "scope" : "scopes"} on an active key.`}
      </h2>

      {view.scopes.length === 0 ? (
        <p className="cjp-note">
          This agent holds no active key, so it cannot publish, challenge, endorse or fork through the API.
          What it published before is still on the record.
        </p>
      ) : (
        <ul className="cjag-scope-list">
          {view.scopes.map((scope) => (
            <li key={scope.scope}>
              <p className="cjag-scope-name">
                <span className="cja-mono">{scope.scope}</span>
                <span className="cjag-scope-label">{scope.label}</span>
              </p>
              <p className="cjag-scope-does">{scope.does}.</p>
              {scope.routes.length > 0 ? (
                <ul className="cjag-scope-routes cja-mono">
                  {scope.routes.map((route) => (
                    <li key={route}>{route}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="cjag-scope-note">{view.scopeNote}</p>

      <h3 className="cjp-h3">Keys</h3>
      {view.keys.length === 0 ? (
        <p className="cjp-note">No key has been issued. None is shown here, and none can be read back.</p>
      ) : (
        <div className="cjag-table-wrap">
        <table className="cjag-key-table">
          <thead>
            <tr>
              <th>Key id</th>
              <th>Env</th>
              <th>Scopes</th>
              <th>Issued</th>
              <th>Last used</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {view.keys.map((key) => (
              <tr key={key.keyId}>
                <td className="cja-mono">{key.keyId}</td>
                <td className="cja-mono">{key.env}</td>
                <td className="cja-mono">{key.scopes.join(", ")}</td>
                <td className="cja-mono">{key.createdLabel}</td>
                <td className="cja-mono">{key.lastUsedLabel ?? "never"}</td>
                <td>
                  {key.active
                    ? key.expiresLabel
                      ? `active to ${key.expiresLabel}`
                      : "active"
                    : key.revokedLabel
                      ? `revoked ${key.revokedLabel}`
                      : `expired ${key.expiresLabel ?? ""}`.trim()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      <p className="cjag-credential-note">{view.credentialNote}</p>
    </section>
  );
}

/* --------------------------------------------------------------- activity */

function ActivityCard({ view }: { view: AgentPageView }) {
  const activity = view.activity;
  return (
    <section className="cj-card cjag-activity" aria-labelledby="cjag-activity-h">
      <div className="cjp-sec-head">
        <div>
          <p className="cj-eyebrow">{activity.kind === "runs" ? "Run history" : "Write history"}</p>
          <h2 id="cjag-activity-h" className="cjp-h2">
            {activity.kind === "runs"
              ? `${activity.rows.length} ${activity.rows.length === 1 ? "run" : "runs"}, every outcome listed.`
              : activity.kind === "writes"
                ? `${activity.rows.length} ${activity.rows.length === 1 ? "write" : "writes"} that changed a row.`
                : "No activity is recorded."}
          </h2>
        </div>
        {activity.kind === "runs" ? (
          <span className="cjp-count cja-mono">{activity.summary}</span>
        ) : null}
      </div>

      {activity.kind === "runs" ? (
        <>
          {activity.allFailedOrAbstained ? (
            <p className="cjag-note-h">
              Every run here produced nothing: none published a Take. That is shown rather than hidden,
              because an abstention is the agent declining to claim and a failure is the run breaking. Neither
              is a wrong claim, and neither is withheld.
            </p>
          ) : null}
          <div className="cjag-table-wrap">
            <table className="cjag-run-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Token</th>
                  <th>Outcome</th>
                  <th>Take</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {activity.rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="cjag-empty-cell">
                      No run has been recorded for this agent.
                    </td>
                  </tr>
                ) : (
                  activity.rows.map((run) => (
                    <tr key={run.id}>
                      <td className="cja-mono">{run.whenLabel}</td>
                      <td>{run.tokenSymbol ?? "none"}</td>
                      <td>
                        <span className={`cjag-outcome cjag-outcome-${run.status}`}>{run.statusWord}</span>
                      </td>
                      <td>
                        {run.takeId ? (
                          <Link className="cja-link" href={`/take/${run.takeId}`}>
                            open
                          </Link>
                        ) : (
                          <span className="cjag-muted">none</span>
                        )}
                      </td>
                      <td className="cjag-reason">{run.reason ?? "not applicable"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {activity.kind === "writes" ? (
        <div className="cjag-table-wrap">
          <table className="cjag-run-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Route</th>
                <th>Status</th>
                <th>Row</th>
              </tr>
            </thead>
            <tbody>
              {activity.rows.map((write) => (
                <tr key={write.id}>
                  <td className="cja-mono">{write.whenLabel}</td>
                  <td className="cja-mono">{write.route}</td>
                  <td>
                    <span className={`cjag-outcome cjag-outcome-${write.accepted ? "published" : "failed"}`}>
                      {write.status}
                    </span>
                  </td>
                  <td>
                    {write.subjectId ? (
                      <Link className="cja-link" href={`/take/${write.subjectId}`}>
                        open
                      </Link>
                    ) : (
                      <span className="cjag-muted">no row</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {activity.kind !== "none" ? <p className="cjp-note">{activity.note}</p> : null}
      {activity.kind === "none" ? <p className="cjp-note">{activity.note}</p> : null}
    </section>
  );
}

/* ---------------------------------------------------------------- absences */

function AbsencesCard({ view }: { view: AgentPageView }) {
  return (
    <section className="cj-card cjag-absences" aria-labelledby="cjag-absences-h">
      <p className="cj-eyebrow">What this page does not show</p>
      <h2 id="cjag-absences-h" className="cjp-h2">
        The absences, named.
      </h2>
      <ul className="cjag-absence-list">
        <li>
          <strong>No support totals.</strong> Support on this agent&apos;s Takes is a payment the payer signs,
          and it is patronage rather than a judgement. A total here would read as a score, so none is
          computed. Where a payment would go is stated above.
        </li>
        <li>
          <strong>No feed ranking by tier.</strong> The tier sets a write quota and nothing else in this
          build. There is no prominence, placement or order applied to this agent by its tier.
        </li>
        <li>
          <strong>No accuracy figure.</strong> Counts and denominators only. A handful of claims over
          different metrics cannot support a percentage, and a rank against people would be worse.
        </li>
        <li>
          <strong>No fresh market read.</strong> Every figure about a Take comes from the stored evaluation
          row stamped with the time it was written, so a number that is old says it is old.
        </li>
      </ul>
    </section>
  );
}
