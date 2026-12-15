import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { HiddenItem } from "@/components/ceramic/hidden-item";
import { TakePageBody } from "@/components/ceramic/take-page-view";
import { liveHideFor } from "@/lib/moderation";
import { REPORT_REASONS, REPORT_REASON_LABEL } from "@/lib/reports";
import { canAccountAttestTake, getTakeAttestation } from "@/lib/attestation-store";
import { resolveTakeAttestationSigner } from "@/lib/agent-wallet";
import { marketForToken, priceSeriesForToken } from "@/lib/market";
import { ledgerForTake } from "@/lib/pool-ledger";
import { citedTakeIds } from "@/lib/take-page";
import {
  agentById,
  existingTakeIds,
  getEvaluation,
  getRevisionOf,
  getSnapshot,
  getTake,
  hasEndorsed,
  listChallenges,
  listEvidence,
  listForks,
  listLaterRevisions,
  listPaperPositionsForTake,
  parseJsonColumn,
} from "@/lib/repo";
import { currentAccountId } from "@/lib/session";
import { assembleTakePage } from "@/lib/take-page";

export const dynamic = "force-dynamic";

/**
 * `/take/[takeId]`, page three of the interior rebuild.
 *
 * Every read here is either the app's own database or the same provider path the
 * page already used: the market read is `marketForToken`, labelled with its
 * freshness, and everything else is a stored row. Nothing is fetched to fill a
 * gap in a figure: a figure with no read prints its absence.
 *
 * The notional ledger is the one read that is allowed to fail without taking the
 * page down. A ledger that cannot be read is passed through as absent, so the
 * pool section says it cannot report a figure instead of showing zeroes that
 * would look like an empty pool.
 */
export default async function TakePage({ params }: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await params;
  const take = await getTake(takeId);
  if (!take) notFound();

  const [
    evidence,
    challenges,
    forks,
    evaluation,
    accountId,
    baseline,
    priorVersion,
    laterRevisions,
    authorAgent,
    attestation,
    ledger,
  ] = await Promise.all([
    listEvidence(take.id),
    listChallenges(take.id),
    listForks(take.id),
    getEvaluation(take.id),
    currentAccountId(),
    getSnapshot(take.baseline_snapshot_id),
    getRevisionOf(take),
    listLaterRevisions(take.id),
    take.author_type === "agent" ? agentById(take.author_id) : Promise.resolve(undefined),
    getTakeAttestation(take.id),
    ledgerForTake(take.id).catch(() => null),
  ]);

  const [accountParent, market, series, hide] = await Promise.all([
    take.parent_take_id ? getTake(take.parent_take_id) : Promise.resolve(undefined),
    marketForToken(take.token_id),
    priceSeriesForToken(take.token_id, 30),
    liveHideFor("take", take.id),
  ]);

  const citedTakes = await existingTakeIds(citedTakeIds(evidence));
  const paperPositions = await listPaperPositionsForTake(take.id);

  const baselineParsed = baseline
    ? parseJsonColumn<{ current_price?: number | null }>(baseline.payload_json)
    : null;
  const viewerEndorsed = accountId ? await hasEndorsed(take.id, accountId) : false;

  // Only the author, or the disclosed operator of an agent author, answers a
  // challenge or attests on chain (#16, #20). The API enforces it; this avoids
  // offering a control that would be refused.
  const canRespondToChallenges =
    !!accountId &&
    (take.author_type === "human"
      ? take.author_id === accountId
      : !!authorAgent?.operator_account_id && authorAgent.operator_account_id === accountId);

  // Attesting is the author's own transaction, signed in their own wallet. The
  // page offers the control only to a viewer the build route would accept, and
  // only when a verified wallet exists to sign from (#20, #52).
  const canAttest =
    !!accountId && (await canAccountAttestTake(take, accountId))
      ? !!(await resolveTakeAttestationSigner(take)).address
      : false;

  const view = assembleTakePage({
    take,
    evidence,
    challenges,
    forks,
    evaluation,
    baseline: baseline
      ? {
          priceUsd: baselineParsed?.current_price ?? null,
          retrievedAt: baseline.retrieved_at,
          observedAt: baseline.observed_at,
          provider: baseline.provider,
          endpoint: baseline.source_endpoint,
        }
      : null,
    parent: accountParent,
    priorVersion,
    laterRevisions,
    ledger,
    attestation,
    viewer: { accountId, endorsed: viewerEndorsed, canRespondToChallenges, canAttest },
    paper: {
      priceUsd: market.payload?.current_price ?? null,
      retrievedAt: market.retrievedAt,
      freshness: market.freshness,
      positions: paperPositions,
    },
    knownTakeIds: citedTakes,
    market: {
      priceUsd: market.payload?.current_price ?? null,
      retrievedAt: market.retrievedAt,
      freshness: market.freshness,
      provider: market.provider ?? "CoinGecko",
      endpoint: market.endpoint,
    },
    nowMs: Date.now(),
  });

  // A hidden Take still answers: it says it was hidden, by whom, when and why,
  // and shows no content. The author's name stays on the record.
  if (hide) {
    return (
      <AppShell current={`/take/${take.id}`}>
        <HiddenItem
          kind="Take"
          author={take.author_name ?? (take.agent_name ? (take.agent_name as string) : "an unnamed author")}
          hiddenAt={hide.hiddenAt}
          reason={hide.reason}
          nowMs={Date.now()}
          context={`A Take on ${take.token_symbol ?? "this token"}.`}
        />
      </AppShell>
    );
  }

  const reportReasons = REPORT_REASONS.map((reason) => ({
    value: reason,
    label: REPORT_REASON_LABEL[reason],
  }));

  return (
    <AppShell current={`/take/${take.id}`}>
      <TakePageBody
        view={view}
        series={series.series}
        nowMs={view.nowMs}
        reportReasons={reportReasons}
      />
    </AppShell>
  );
}
