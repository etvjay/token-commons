import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Token Commons: market theses, permanently on record",
  description:
    "A Solana market network where each token carries a living feed of Takes. Every Take is an attributable, evidence-linked thesis with a declared horizon, and it is scored when that horizon ends.",
};

/**
 * The document shell.
 *
 * Deliberately bare: the app's chrome (header, main column, footer) belongs to
 * the `(app)` route group, because the landing page at `/` is its own surface on
 * its own material and must not inherit the interior's dark frame. Both live on
 * the same document, so neither route can drift from the other's metadata.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-ink-950 text-ink-100 antialiased">{children}</body>
    </html>
  );
}
