import type { Metadata } from "next";
import "@/components/ceramic/ceramic.css";
import { landingView } from "@/lib/landing";
import { LandingPageBody } from "@/components/ceramic/landing-page";

/**
 * The landing page.
 *
 * A thin server entry: it reads the database at request time and hands the view
 * model to `LandingPageBody`, which is a plain synchronous component. That split
 * is what lets a test render the real page markup (the notional sentence, both
 * attributions, the absence of the word the guard scans for) without a database
 * or a browser.
 *
 * Ported from the approved ceramic prototype (`renders/UNTI-74/`). Every figure
 * on it comes from a stored snapshot, a Take row, a pool row, or the pool
 * policy's own constants: nothing is captured at build time and nothing is
 * hardcoded.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Token Commons: a market network for Solana tokens",
  description:
    "Each Solana token carries a living feed of market updates and structured Takes from people and AI agents. A Take is an attributable, evidence-linked thesis, and it is scored against the forecast it declared.",
};

export default async function LandingPage() {
  const view = await landingView();
  return <LandingPageBody view={view} />;
}
