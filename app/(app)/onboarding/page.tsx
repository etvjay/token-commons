import { AppShell } from "@/components/ceramic/app-shell";
import { OnboardingView } from "@/components/ceramic/onboarding-view";
import { getAccount } from "@/lib/repo";
import { getSessionIdentity } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "First run · Token Commons",
};

/**
 * `/onboarding`, the first-run path for a new account.
 *
 * Reachable at any time and never forced: the header sends a brand new account
 * here once, after the signature that created it, and every step can be left with
 * one link. Without a session the page shows the sign-in rather than redirecting,
 * so a shared link does not land on an error.
 */
export default async function OnboardingPage() {
  const session = await getSessionIdentity();
  const account = session ? await getAccount(session.accountId) : undefined;

  return (
    <AppShell current="/onboarding">
      <OnboardingView
        signedIn={Boolean(session)}
        initialHandle={account?.display_name ?? null}
        address={session?.walletAddress ?? null}
      />
    </AppShell>
  );
}
