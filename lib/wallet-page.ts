/**
 * `/wallet`, assembled.
 *
 * The page a cautious person reads before publishing anything, so it has one job:
 * say what is already on the record under this address, and what signing the
 * next thing would add. Everything here is a stored row; nothing is fetched to
 * fill a gap, and a figure with no read prints its absence instead of a zero.
 *
 * Split from the route so every state can be rendered from fixtures in a test:
 * signed out, signed in with no handle, an account with no identity row, an
 * account that operates an agent, and an unreadable support asset.
 */

import { abbreviateAddr, isoDate, relativeTime } from "./format";
import { formatAtoms } from "./swap-amounts";
import {
  describeSupportStatus,
  describeTradeStatus,
  explorerTxUrl,
  formatRecordedAmount,
  mintLabel,
  readQuoteAmounts,
  type StatusTone,
} from "./wallet";
import { recordSentence, type IdentityCounts } from "./identity";
import type { OperatedAgent } from "./repo";

export interface WalletIdentityView {
  id: string;
  address: string;
  short: string;
  network: string;
  verifiedAt: string | null;
  verifiedLabel: string;
  isPayout: boolean;
}

export interface WalletTradeView {
  id: string;
  action: string;
  tokenSymbol: string;
  takeId: string | null;
  statusLabel: string;
  statusDetail: string;
  tone: StatusTone;
  settled: boolean;
  amountsLabel: string;
  recordedAt: string;
  signature: string | null;
  explorer: string | null;
}

export interface WalletPaymentView {
  id: string;
  amountLabel: string;
  symbol: string;
  statusLabel: string;
  statusDetail: string;
  tone: StatusTone;
  settled: boolean;
  targetLabel: string;
  targetHref: string | null;
  paidAt: string;
  signature: string | null;
  explorer: string | null;
}

export interface WalletPageView {
  signedIn: boolean;
  accountId: string | null;
  handle: string | null;
  identity: WalletIdentityView | null;
  identities: WalletIdentityView[];
  operatedAgents: OperatedAgent[];
  counts: IdentityCounts;
  /** "N Takes · N challenges · N endorsements", every number counted. */
  recordLine: string;
  publishActivity: boolean;
  trades: WalletTradeView[];
  payments: WalletPaymentView[];
  /** Named absence: the support asset's decimals could not be read. */
  supportAssetUnreadable: boolean;
  /** True when the page was reloaded because its session had gone. */
  sessionEnded: boolean;
}

export interface WalletPageInput {
  accountId: string | null;
  handle: string | null;
  identities: readonly {
    id: string;
    network: string;
    wallet_address: string;
    verified_at: string | null;
    is_payout_wallet: boolean;
  }[];
  operatedAgents: readonly OperatedAgent[];
  counts: IdentityCounts;
  publishActivity: boolean;
  trades: readonly {
    id: string;
    action: string;
    status: string;
    input_mint: string;
    output_mint: string;
    quote_json: unknown;
    take_id: string | null;
    token_symbol: string;
    created_at: string;
    receipt_signature: string | null;
  }[];
  payments: readonly {
    id: string;
    amount_atomic: string;
    token_mint: string;
    status: string;
    tx_signature: string | null;
    network: string;
    created_at: string;
    target_type: "take" | "challenge";
    target_title: string | null;
    target_take_id: string | null;
    recipient_display_name: string | null;
    recipient_wallet_address: string;
  }[];
  symbols: Readonly<Record<string, string>>;
  supportAsset: { mint: string; decimals: number } | null;
  sessionEnded?: boolean;
  nowMs?: number;
}

function identityView(row: WalletPageInput["identities"][number]): WalletIdentityView {
  return {
    id: row.id,
    address: row.wallet_address,
    short: abbreviateAddr(row.wallet_address),
    network: row.network,
    verifiedAt: row.verified_at,
    verifiedLabel: row.verified_at ? `${isoDate(row.verified_at)}` : "no verification time stored",
    isPayout: row.is_payout_wallet,
  };
}

export function assembleWalletPage(input: WalletPageInput): WalletPageView {
  const nowMs = input.nowMs ?? Date.now();
  const identities = input.identities.map(identityView);
  // The first verified identity is the one a session reports, so it is the one
  // this page describes as "the address". It is not called primary anywhere.
  const identity = identities[0] ?? null;

  const trades = input.trades.map((t): WalletTradeView => {
    const status = describeTradeStatus(t.status);
    const amounts = readQuoteAmounts(t.quote_json);
    const inLabel = mintLabel(t.input_mint, input.symbols);
    const outLabel = mintLabel(t.output_mint, input.symbols);
    const inAmount = formatRecordedAmount(amounts.inAmount, amounts.inputDecimals);
    const output =
      amounts.outAmount === null || amounts.outputDecimals === null
        ? "amount not recorded"
        : `${formatRecordedAmount(amounts.outAmount, amounts.outputDecimals)} ${outLabel}`;
    return {
      id: t.id,
      action: t.action,
      tokenSymbol: t.token_symbol,
      takeId: t.take_id,
      statusLabel: status.label,
      statusDetail: status.detail,
      tone: status.tone,
      settled: status.settled,
      amountsLabel: `${inAmount} ${inLabel} to ${output}`,
      recordedAt: relativeTime(t.created_at, nowMs),
      signature: t.receipt_signature,
      // The cluster a receipt landed on is part of its link, never assumed. Swap
      // intents in this build are all priced on the devnet quote path.
      explorer: explorerTxUrl(t.receipt_signature, "solana-devnet"),
    };
  });

  const payments = input.payments.map((p): WalletPaymentView => {
    const status = describeSupportStatus(p.status);
    const symbol = mintLabel(p.token_mint, input.symbols);
    const amount =
      input.supportAsset && input.supportAsset.mint === p.token_mint
        ? `${formatAtoms(p.amount_atomic, input.supportAsset.decimals)} ${symbol}`
        : `amount withheld (${symbol})`;
    return {
      id: p.id,
      amountLabel: amount,
      symbol,
      statusLabel: status.label,
      statusDetail: status.detail,
      tone: status.tone,
      settled: status.settled,
      targetLabel: p.target_title ?? `${p.target_type} with no title stored`,
      targetHref: p.target_take_id ? `/take/${p.target_take_id}` : null,
      paidAt: relativeTime(p.created_at, nowMs),
      signature: p.tx_signature,
      explorer: explorerTxUrl(p.tx_signature, p.network),
    };
  });

  return {
    signedIn: Boolean(input.accountId),
    accountId: input.accountId,
    handle: input.handle,
    identity,
    identities,
    operatedAgents: [...input.operatedAgents],
    counts: input.counts,
    recordLine: recordSentence(input.counts),
    publishActivity: input.publishActivity,
    trades,
    payments,
    supportAssetUnreadable: input.supportAsset === null && input.payments.length > 0,
    sessionEnded: input.sessionEnded === true,
  };
}
