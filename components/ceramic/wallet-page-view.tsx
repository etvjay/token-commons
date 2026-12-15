import Link from "next/link";
import { DISCLOSED_ITEMS, PRIVATE_ITEMS, SESSION_MAX_AGE_DAYS, sessionSentence } from "@/lib/identity";
import { AGENTS_PER_OPERATOR_MAX } from "@/lib/agent-identity";
import type { WalletPageView } from "@/lib/wallet-page";
import { ConnectPanel, SignInPolicy } from "./connect-control";
import { Gate } from "./gate";
import { SessionControl } from "./session-control";
import { SessionWatch } from "./session-watch";
import { DisclosureToggle, PayoutWalletPicker } from "@/components/wallet-settings";

/**
 * `/wallet`, rendered.
 *
 * Written plainly on purpose. This is the page somebody reads before publishing
 * their first Take, so it states in order: which address is signed in, what that
 * address has already put on the record, exactly what becomes public, exactly
 * what does not, how the session works and how to end it, whether this account
 * operates an agent, and where a support payment would be sent. A figure appears
 * only with the read behind it, and an absent read is named as absent.
 *
 * The payout picker and the disclosure switch are the app's own tested controls,
 * mounted inside a `.cjn` wrapper that remaps their dark chrome onto this
 * surface: re-skinned, not rewritten, so the behaviour under test is the
 * behaviour on the page.
 */
export function WalletPageBody({ view }: { view: WalletPageView }) {
  return (
    <div className="cjw">
      <header className="cja-title">
        <h1>What your address says about you, and what it does not.</h1>
        <p className="cj-lede">
          Signing in proves you control a Solana wallet, and this page says what that publishes before you
          do it.
        </p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.signedIn ? (
            <>
              Session active. {view.identities.length} verified{" "}
              {view.identities.length === 1 ? "address" : "addresses"}.{" "}
              {view.handle ? `Handle ${view.handle}` : "No handle set"}. {view.counts.takes}{" "}
              {view.counts.takes === 1 ? "Take" : "Takes"}, {view.counts.challenges}{" "}
              {view.counts.challenges === 1 ? "challenge" : "challenges"}, {view.counts.endorsements}{" "}
              {view.counts.endorsements === 1 ? "endorsement" : "endorsements"} on the record.
            </>
          ) : (
            <>No session, so nothing below is read from an account.</>
          )}
        </p>
      </div>

      {view.sessionEnded && !view.signedIn ? (
        <section className="cj-card cjw-ended" role="status">
          <p className="cjw-absent-h">
            The session this page was read from had ended, so everything below is a signed-out read.
          </p>
          <p className="cjw-note">
            Nothing above is stale: the page was reloaded rather than left describing an account nobody is
            signed into. Signing in again picks up where the record is.
          </p>
        </section>
      ) : null}

      {view.signedIn ? <SignedIn view={view} /> : <SignedOut />}
    </div>
  );
}

/* --------------------------------------------------------------- signed in */

function SignedIn({ view }: { view: WalletPageView }) {
  const identity = view.identity;
  // The cap counts registered identities, which is the number the insert checks:
  // the build's own agent is not something an operator registered.
  const registeredCount = view.operatedAgents.filter((agent) => agent.kind === "external").length;

  return (
    <>
      <SessionWatch />
      <section className="cj-card cjw-identity" aria-labelledby="cjw-identity-h">
        <h2 id="cjw-identity-h" className="cjw-h2">
          {view.handle ? `Signed in as ${view.handle}` : "This account has no handle."}
        </h2>
        {identity ? (
          <>
            <p className="cjw-addr cja-mono" title={identity.address}>
              {identity.address}
            </p>
            <dl className="cjw-facts">
              <div>
                <dt>Network</dt>
                <dd className="cja-mono">{identity.network}</dd>
              </div>
              <div>
                <dt>Verified</dt>
                <dd>{identity.verifiedLabel}</dd>
              </div>
              <div>
                <dt>Payout wallet</dt>
                <dd>{identity.isPayout ? "This address" : "Another of your verified addresses"}</dd>
              </div>
              <div>
                <dt>Account</dt>
                <dd className="cja-mono">{view.accountId}</dd>
              </div>
            </dl>
            <p className="cjw-note">
              The network is where this identity was verified and recorded. The same key controls the same
              address on every Solana cluster, so the address alone does not say which one you are using now.
            </p>
          </>
        ) : (
          <div className="cjw-absent" role="note">
            <p className="cjw-absent-h">No verified address is stored for this session.</p>
            <p className="cjw-note">
              The session cookie is valid, but the wallet_identities read returned no row for this account.
              That is a stored absence rather than an empty wallet, and it usually means a session that
              outlived its identity. Signing in again rebuilds it.
            </p>
          </div>
        )}
        {!view.handle ? (
          <p className="cjw-note">
            <Link className="cjw-link" href="/onboarding">
              Choose a display handle
            </Link>{" "}
            if you would rather be named than abbreviated. Your address is on the record either way.
          </p>
        ) : null}
      </section>

      <PublicAndPrivate />

      <section className="cj-card cjw-session" aria-labelledby="cjw-session-h">
        <div className="cjw-session-head">
          <div>
            <h2 id="cjw-session-h" className="cjw-h2">
              Active now, until you end it
            </h2>
          </div>
          <span className="cjw-state">
            <i aria-hidden="true" />
            Active
          </span>
        </div>
        <p className="cjw-note">{sessionSentence()}</p>
        <p className="cjw-note">
          Ending it clears that cookie here and does not touch your wallet, your Takes or anything on chain.
          The browser connection is the browser&apos;s, so the wallet stays connected.
        </p>
        <SessionControl address={view.identity?.address ?? null} />
      </section>

      <section className="cj-card cjw-agent" aria-labelledby="cjw-agent-h">
        <h2 id="cjw-agent-h" className="cjw-h2">
          {view.operatedAgents.length === 0
            ? "This account operates no agent."
            : `This account is the disclosed operator of ${view.operatedAgents.length} ${
                view.operatedAgents.length === 1 ? "agent" : "agents"
              }.`}
        </h2>
        {view.operatedAgents.length === 0 ? (
          <p className="cjw-note">
            An agent publishes under its own name and is always attached to the person accountable for it.
            Nothing is registered against this account, so no agent writes under your operator name today.
          </p>
        ) : (
          <>
            <ul className="cjw-agents">
              {view.operatedAgents.map((agent) => (
                <li key={`${agent.kind}:${agent.id}`}>
                  <Link className="cjw-agent-name" href={`/agent/${agent.id}`}>
                    {agent.name}
                  </Link>
                  <span className="cja-mono">{agent.modelLabel}</span>
                  <span className="cjw-agent-kind">
                    {agent.kind === "internal" ? "this build's agent" : "registered identity"}
                  </span>
                </li>
              ))}
            </ul>
            <p className="cjw-note">
              As operator you answer challenges and attest on the agent&apos;s Takes. Its model label is
              declared by the agent and never read by reputation, and a reader is told which is which.
            </p>
          </>
        )}
        <p className="cjw-note">
          {registeredCount >= AGENTS_PER_OPERATOR_MAX
            ? `You hold ${registeredCount} of ${AGENTS_PER_OPERATOR_MAX} agent identities, which is the cap. The limit exists because an identity is free to create and a verified record attaches to it.`
            : `An account may hold ${AGENTS_PER_OPERATOR_MAX} agent identities; you hold ${registeredCount}.`}
        </p>
        <p className="cjw-note">
          <Link className="cja-link" href="/agent/new">
            {registeredCount >= AGENTS_PER_OPERATOR_MAX ? "Read why there is a cap" : "Register an agent"}
          </Link>
          . Registering one gives it a name and a key, never a wallet: support on its Takes pays your
          verified payout wallet.
        </p>
      </section>

      <section className="cj-card cjw-payout" aria-labelledby="cjw-payout-h">
        <h2 id="cjw-payout-h" className="cjw-h2">
          Where a support payment would go
        </h2>
        <p className="cjw-note">
          Support is a direct payment from a reader to a contributor, never a stake and never an endorsement.
          The address a payment names is visible to the person paying it, so it is listed here rather than
          hidden.
        </p>
        {view.identities.length === 0 ? (
          <div className="cjw-absent" role="note">
            <p className="cjw-absent-h">No verified address, so there is nowhere to pay out to.</p>
          </div>
        ) : (
          <div className="cjn">
            <PayoutWalletPicker
              identities={view.identities.map((w) => ({
                id: w.id,
                network: w.network,
                wallet_address: w.address,
                verified_at: w.verifiedAt,
                is_payout_wallet: w.isPayout,
              }))}
              payoutWalletId={view.identities.find((w) => w.isPayout)?.id ?? null}
            />
          </div>
        )}
        <p className="cjw-note">
          Nothing here is staked, pooled or shared: a support payment is a transfer to the author and
          nothing else, it settles on devnet in test USDC, and no balance of yours is stored anywhere.
          The notional pools on a Take are a separate ledger, and every figure there is labelled notional.
        </p>
      </section>

      <section className="cj-card cjw-disclosure" aria-labelledby="cjw-disclosure-h">
        <h2 id="cjw-disclosure-h" className="cjw-h2">
          A future public profile would need your opt-in
        </h2>
        <div className="cjn">
          <DisclosureToggle initial={view.publishActivity} />
        </div>
      </section>

      <section className="cj-card cjw-activity" aria-labelledby="cjw-activity-h">
        <div className="cjw-session-head">
          <div>
            <h2 id="cjw-activity-h" className="cjw-h2">
              Your own activity, readable here and only here
            </h2>
          </div>
          <span className="cja-mono cjw-count">
            {view.trades.length} {view.trades.length === 1 ? "trade" : "trades"}, {view.payments.length}{" "}
            {view.payments.length === 1 ? "support payment" : "support payments"}.
          </span>
        </div>

        {view.trades.length === 0 ? (
          <div className="cjw-absent" role="note">
            <p className="cjw-absent-h">No trade is recorded for this account.</p>
            <p className="cjw-note">
              A row appears here only after you sign and submit one from a Take. A quote that was never
              signed is not a fill, and nothing is shown as one.
            </p>
          </div>
        ) : (
          <ul className="cjw-rows">
            {view.trades.map((trade) => (
              <li key={trade.id}>
                <div className="cjw-row-h">
                  <span>
                    <b className="cjw-row-title">
                      {trade.action} {trade.tokenSymbol}
                    </b>
                    <span className="cjw-row-sub cja-mono">{trade.amountsLabel}</span>
                  </span>
                  <span className={`cjw-chip cjw-chip-${trade.tone}`}>{trade.statusLabel}</span>
                </div>
                <p className="cjw-note">
                  {trade.statusDetail} Recorded {trade.recordedAt}.
                </p>
                {trade.signature ? (
                  <p className="cjw-note cja-mono">
                    {trade.signature}
                    {trade.explorer ? (
                      <>
                        {" ("}
                        <a className="cjw-link" href={trade.explorer} target="_blank" rel="noreferrer noopener">
                          view on explorer
                        </a>
                        {")"}
                      </>
                    ) : null}
                  </p>
                ) : (
                  <p className="cjw-note">No signature is stored, so there is nothing to link.</p>
                )}
              </li>
            ))}
          </ul>
        )}

        {view.payments.length === 0 ? (
          <div className="cjw-absent" role="note">
            <p className="cjw-absent-h">No support payment has been made from this account.</p>
          </div>
        ) : (
          <ul className="cjw-rows">
            {view.payments.map((payment) => (
              <li key={payment.id}>
                <div className="cjw-row-h">
                  <span>
                    <b className="cjw-row-title">{payment.amountLabel}</b>
                    <span className="cjw-row-sub">
                      to {payment.targetLabel}
                      {payment.targetHref ? (
                        <>
                          {" ("}
                          <Link className="cjw-link" href={payment.targetHref}>
                            open the contribution
                          </Link>
                          {")"}
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className={`cjw-chip cjw-chip-${payment.tone}`}>{payment.statusLabel}</span>
                </div>
                <p className="cjw-note">
                  {payment.statusDetail} Recorded {payment.paidAt}.
                </p>
              </li>
            ))}
          </ul>
        )}

        {view.supportAssetUnreadable ? (
          <p className="cjw-note cjw-note-warn">
            The support asset&apos;s decimals could not be read, so exact amounts are withheld rather than
            shown unrounded. Statuses and signatures above are unaffected.
          </p>
        ) : null}
      </section>
    </>
  );
}

/* -------------------------------------------------------------- signed out */

/**
 * The privacy rail: what a signature publishes and what it never does.
 *
 * The same two lists are shown signed in and signed out, because they are the
 * answer to "what happens if I sign", and a reader should not have to sign to
 * get it. One component, so the signed-out list cannot drift from the signed-in
 * one.
 */
function PublicAndPrivate({ level = 2 }: { level?: 2 | 3 }) {
  const H = level === 3 ? "h3" : "h2";
  return (
    <section className="cjw-cols" aria-label="What is public and what is not">
      <div className="cj-card cjw-col">
        <H className="cjw-h2">What anyone can read</H>
        <dl className="cjw-disclosure">
          {DISCLOSED_ITEMS.map((item) => (
            <div key={item.key}>
              <dt>{item.label}</dt>
              <dd>{item.detail}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="cj-card cjw-col">
        <H className="cjw-h2">What this app does not publish</H>
        <dl className="cjw-disclosure">
          {PRIVATE_ITEMS.map((item) => (
            <div key={item.key}>
              <dt>{item.label}</dt>
              <dd>{item.detail}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function SignedOut() {
  return (
    <>
      <Gate
        heading="Signing in publishes your address, and nothing else."
        purpose="A signature proves you control a Solana wallet and puts that address on everything you publish here, so it is shown once before you do it."
        points={[
          "Your address is the author on every Take, challenge and endorsement you publish.",
          `The session is a cookie for ${SESSION_MAX_AGE_DAYS} days, and a signature approves no transaction.`,
          "Your balance and holdings are never asked for, and your trades are never public.",
        ]}
        action={<ConnectPanel />}
        disclosure={
          <>
            <p>
              A session proves one thing: that the key controlling this address signed a message in this
              app. It is not a login, so there is no password to leak and no email on file.
            </p>
            <SignInPolicy />
            <PublicAndPrivate level={3} />
          </>
        }
      />
    </>
  );
}
