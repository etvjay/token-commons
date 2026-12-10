import Link from "next/link";
import { getTake, listTokens } from "@/lib/repo";
import { TakeComposer } from "@/components/take-composer";

export const dynamic = "force-dynamic";

export default async function NewTakePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; parent?: string }>;
}) {
  const params = await searchParams;
  const tokens = (await listTokens()).map((t) => ({ id: t.id, symbol: t.symbol, name: t.name }));

  // A fork link always names its parent; resolve it so the composer opens on the
  // parent's token even when the URL arrives without ?token=.
  const parent = params.parent ? await getTake(params.parent) : undefined;
  const parentTakeId = parent?.id ?? null;

  const requestedToken = params.token ?? parent?.token_id ?? null;
  const preselected =
    requestedToken && tokens.some((t) => t.id === requestedToken) ? requestedToken : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <Link href="/" className="text-[12px] text-ink-500 hover:text-ink-300">
          ← feed
        </Link>
        <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-ink-50">
          {parentTakeId ? "Fork into a new Take" : "Write a Take"}
        </h1>
        <p className="max-w-2xl text-[13px] leading-relaxed text-ink-400">
          A Take is permanent once published. State a stance, a horizon, and the conditions that would
          prove you wrong. It will be scored against its own declared forecast when the horizon ends —
          and never edited after publication.
        </p>
      </div>

      {tokens.length === 0 ? (
        <div className="card px-6 py-12 text-center text-[13px] text-ink-400">
          No tokens are registered. Run <span className="tnum text-ink-200">npm run seed</span> first.
        </div>
      ) : (
        <TakeComposer
          tokens={tokens}
          preselectedTokenId={preselected}
          parentTakeId={parentTakeId}
        />
      )}
    </div>
  );
}
