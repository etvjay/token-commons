import Link from "next/link";
import { currentAccountId } from "@/lib/session";
import {
  getAccountSettings,
  listSupportPaymentsMade,
  listTradeActivity,
  listWalletIdentities,
  type SupportPaymentRow,
  type TradeActivityRow,
} from "@/lib/repo";
import { readSupportAssetCached, type SupportAsset } from "@/lib/support-chain";
import { TEST_MINT_ADDRESS, TEST_TOKEN_SYMBOL } from "@/lib/swap-config";
import { shortAddr, isoDate, relativeTime } from "@/lib/format";
import { formatAtoms } from "@/lib/swap-amounts";
import {
  describeSupportStatus,
  describeTradeStatus,
  explorerTxUrl,
  formatRecordedAmount,
  mintLabel,
  publicProfilePreview,
  readQuoteAmounts,
  totalConfirmedSupport,
} from "@/lib/wallet";
import { Badge } from "@/components/ui";
import { DisclosureToggle, PayoutWalletPicker, WalletSignIn } from "@/components/wallet-settings";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Wallet & activity · Token Commons",
};

const WSOL_MINT_ADDRESS = "So11111111111111111111111111111111111111112";

/** The support asset, if one is configured and readable; otherwise null. */
async function supportAsset(): Promise<SupportAsset | null> {
  try {
    return await readSupportAssetCached();
  } catch {
    return null;
  }
}

export default async function WalletPage() {
  const accountId = await currentAccountId();

  if (!accountId) {
    return (
      <div className="mx-auto max-w-2xl">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Wallet &amp; activity</h1>
          <p className="mt-1.5 text-[13px] text-ink-400">
            Your verified wallets, trade receipts, and contribution support, visible to you only.
          </p>
        </header>
        <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
          <h2 className="text-[14px] font-medium text-ink-100">Sign in to see your activity</h2>
          <p className="mt-1.5 mb-4 max-w-xl text-[12.5px] leading-relaxed text-ink-400">
            Signing in proves you control a Solana wallet by asking it to sign a plain-text message.
            It never approves a transaction, and it never publishes a portfolio or trade history.
          </p>
          <WalletSignIn />
          <p className="mt-4 text-[11.5px] text-ink-500">
            Looking for the feed? <Link href="/tokens" className="text-ink-300 underline underline-offset-2 hover:text-ink-50">Every Take is on the feed page</Link>.
          </p>
        </section>
      </div>
    );
  }

  const [identities, settings, trades, payments, asset] = await Promise.all([
    listWalletIdentities(accountId),
    getAccountSettings(accountId),
    listTradeActivity(accountId, 50),
    listSupportPaymentsMade(accountId, 50),
    supportAsset(),
  ]);

  const symbols: Record<string, string> = {
    [WSOL_MINT_ADDRESS]: "SOL",
    [TEST_MINT_ADDRESS]: TEST_TOKEN_SYMBOL,
    ...(asset ? { [asset.mint]: asset.symbol } : {}),
  };

  const primary = identities[0];
  const payoutWalletId = identities.find((w) => w.is_payout_wallet)?.id ?? null;
  const supportTotals = totalConfirmedSupport(payments);
  const confirmedSupportCount = payments.filter((p) => p.status === "confirmed").length;
  const preview = publicProfilePreview({
    tradeCount: trades.length,
    confirmedSupportCount,
  });

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Wallet &amp; activity</h1>
        <p className="mt-1.5 text-[13px] text-ink-400">
          Signed in as{" "}
          <span className="font-mono text-[12.5px] text-ink-200">
            {primary ? primary.wallet_address : accountId}
          </span>
          {primary ? ` on ${primary.network}` : ""}. Only your own records appear below.
        </p>
      </header>

      {/* ------------------------------------------------------- wallets */}
      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[14px] font-medium text-ink-100">Connected wallets</h2>
          <Badge tone="jade">{identities.length} verified</Badge>
        </div>
        {identities.length === 0 ? (
          <p className="text-[12.5px] text-ink-400">
            No verified wallet identity is recorded for this account. Sign-in creates one; if it
            does not appear, the session is stale and signing in again will refresh it.
          </p>
        ) : (
          <ul className="divide-y divide-ink-800/80">
            {identities.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="break-all font-mono text-[12.5px] text-ink-100">{w.wallet_address}</p>
                  <p className="mt-0.5 text-[11px] text-ink-500">
                    {w.network} · verified {isoDate(w.verified_at)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone="jade">Verified</Badge>
                  {w.is_payout_wallet ? <Badge tone="violet">Payout wallet</Badge> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11.5px] leading-relaxed text-ink-500">
          A wallet is verified by a signed message that proves ownership without a private key ever
          leaving it. The network shown is where it was verified; the same key controls the same
          address on every Solana cluster.
        </p>
      </section>

      {/* -------------------------------------------------- payout wallet */}
      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <h2 className="text-[14px] font-medium text-ink-100">Payout wallet</h2>
        <p className="mt-1.5 mb-4 max-w-xl text-[12.5px] leading-relaxed text-ink-400">
          Contribution support for your Takes is paid to this wallet. Only a wallet you verified can
          be chosen, and exactly one per network is the destination.
        </p>
        <PayoutWalletPicker
          identities={identities.map((w) => ({
            id: w.id,
            network: w.network,
            wallet_address: w.wallet_address,
            verified_at: w.verified_at,
            is_payout_wallet: w.is_payout_wallet,
          }))}
          payoutWalletId={payoutWalletId}
        />
      </section>

      {/* ------------------------------------------------- trade receipts */}
      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[14px] font-medium text-ink-100">Trade receipts</h2>
          <Badge>{trades.length} recorded</Badge>
        </div>
        {trades.length === 0 ? (
          <p className="text-[12.5px] text-ink-400">
            No trade has been recorded for this account. A trade appears here only after you sign
            and submit one from a Take.
          </p>
        ) : (
          <ul className="divide-y divide-ink-800/80">
            {trades.map((t) => (
              <TradeRow key={t.id} trade={t} symbols={symbols} />
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11.5px] text-ink-500">
          A receipt exists only for a confirmed transaction. A quoted or failed intent is a record,
          not a fill.
        </p>
      </section>

      {/* --------------------------------------------- contribution support */}
      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[14px] font-medium text-ink-100">Contribution support paid</h2>
          <Badge>{payments.length} payments</Badge>
        </div>

        {supportTotals.length > 0 && asset ? (
          <p className="mb-3 text-[12.5px] text-ink-300">
            Confirmed total:{" "}
            {supportTotals.map((t) => (
              <span key={t.tokenMint} className="tnum font-medium text-jade-400">
                {formatAtoms(t.amountAtomic.toString(), asset.decimals)}{" "}
                {mintLabel(t.tokenMint, symbols)}{" "}
              </span>
            ))}
            <span className="text-ink-500">
              across {confirmedSupportCount} confirmed payment{confirmedSupportCount === 1 ? "" : "s"}
            </span>
          </p>
        ) : null}

        {payments.length === 0 ? (
          <p className="text-[12.5px] text-ink-400">
            You have not supported any contribution yet. Support payments made from this account
            would appear here.
          </p>
        ) : (
          <ul className="divide-y divide-ink-800/80">
            {payments.map((p) => (
              <PaymentRow key={p.id} payment={p} asset={asset} symbols={symbols} />
            ))}
          </ul>
        )}
        {asset === null ? (
          <p className="mt-3 text-[11.5px] text-amber-400">
            The support asset&apos;s decimals could not be read, so exact amounts are withheld rather
            than shown unrounded. Statuses and signatures below are unaffected.
          </p>
        ) : null}
        <p className="mt-3 text-[11.5px] leading-relaxed text-ink-500">
          Support is a direct payment to a contributor and not an endorsement. It never counts toward
          endorsement, ranking, or a Take&apos;s evaluation.
        </p>
      </section>

      {/* ------------------------------------------------------ disclosure */}
      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <h2 className="text-[14px] font-medium text-ink-100">Disclosure</h2>
        <p className="mt-1.5 mb-4 max-w-2xl text-[12.5px] leading-relaxed text-ink-400">
          Connecting a wallet does not publish your portfolio or trade history. This page is the
          only place your activity is assembled, and only you can read it.
        </p>
        <DisclosureToggle initial={settings?.publish_activity ?? false} />
        {settings?.publish_activity ? (
          <div className="mt-4 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
            <p className="text-[11.5px] font-medium uppercase tracking-wider text-amber-400">
              Nothing is published yet
            </p>
            <p className="mt-1 text-[12px] text-ink-300">
              You have opted in for a future public profile. If one shipped, it would show{" "}
              {preview.trades} and {preview.support}. Nothing about any other account would appear.
            </p>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function TradeRow({ trade, symbols }: { trade: TradeActivityRow; symbols: Record<string, string> }) {
  const status = describeTradeStatus(trade.status);
  const amounts = readQuoteAmounts(trade.quote_json);
  const explorer = explorerTxUrl(trade.receipt_signature, "solana-devnet");
  const inLabel = mintLabel(trade.input_mint, symbols);
  const outLabel = mintLabel(trade.output_mint, symbols);

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13px] text-ink-100">
          <span className="font-medium capitalize">{trade.action}</span>{" "}
          <span className="text-ink-300">{trade.token_symbol}</span>{" "}
          {trade.take_id ? (
            <Link href={`/take/${trade.take_id}`} className="text-[11.5px] text-ink-500 underline underline-offset-2 hover:text-ink-300">
              from a Take
            </Link>
          ) : null}
        </p>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="mt-1 tnum text-[12px] text-ink-300">
        {formatRecordedAmount(amounts.inAmount, amounts.inputDecimals)} {inLabel} →{" "}
        {amounts.outAmount === null || amounts.outputDecimals === null ? (
          <>
            <span className="text-ink-500">amount not recorded</span>
          </>
        ) : (
          <>
            {formatRecordedAmount(amounts.outAmount, amounts.outputDecimals)} {outLabel}
          </>
        )}
        <span className="text-ink-500"> · recorded {isoDate(trade.created_at)}</span>
      </p>
      <p className="mt-0.5 text-[11.5px] text-ink-500">{status.detail}</p>
      {trade.receipt_signature ? (
        <p className="mt-1 text-[11.5px] text-ink-500">
          Signature <span className="break-all font-mono text-ink-300">{trade.receipt_signature}</span>
          {trade.receipt_slot ? ` · slot ${Number(trade.receipt_slot).toLocaleString("en-US")}` : ""}
          {" · "}
          <a
            href={explorer ?? "#"}
            target="_blank"
            rel="noreferrer noopener"
            className="text-violet-400 underline underline-offset-2 hover:text-violet-300"
          >
            view on explorer
          </a>
        </p>
      ) : null}
    </li>
  );
}

function PaymentRow({
  payment,
  asset,
  symbols,
}: {
  payment: SupportPaymentRow;
  asset: SupportAsset | null;
  symbols: Record<string, string>;
}) {
  const status = describeSupportStatus(payment.status);
  const explorer = explorerTxUrl(payment.tx_signature, payment.network);
  const label = mintLabel(payment.token_mint, symbols);
  const amount =
    asset && asset.mint === payment.token_mint
      ? formatAtoms(payment.amount_atomic, asset.decimals)
      : "–";

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13px] text-ink-100">
          <span className="tnum font-medium text-ink-50">{amount}</span> {label}
          <span className="text-ink-500"> to </span>
          <span className="text-ink-200">
            {payment.recipient_display_name ?? shortAddr(payment.recipient_wallet_address)}
          </span>
        </p>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="mt-1 text-[12px] text-ink-300">
        {payment.target_type === "take" ? "Take" : "Challenge"}:{" "}
        {payment.target_title ? (
          payment.target_take_id ? (
            <Link
              href={`/take/${payment.target_take_id}`}
              className="text-ink-100 underline underline-offset-2 hover:text-violet-300"
            >
              {payment.target_title}
            </Link>
          ) : (
            payment.target_title
          )
        ) : (
          <span className="text-ink-500">target not recorded</span>
        )}
        <span className="text-ink-500"> · {relativeTime(payment.created_at)}</span>
      </p>
      <p className="mt-0.5 text-[11.5px] text-ink-500">{status.detail}</p>
      {payment.tx_signature ? (
        <p className="mt-1 text-[11.5px] text-ink-500">
          <span className="break-all font-mono text-ink-300">{payment.tx_signature}</span>
          {" · "}
          <a
            href={explorer ?? "#"}
            target="_blank"
            rel="noreferrer noopener"
            className="text-violet-400 underline underline-offset-2 hover:text-violet-300"
          >
            view on explorer
          </a>
        </p>
      ) : null}
    </li>
  );
}
