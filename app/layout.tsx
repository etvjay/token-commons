import type { Metadata } from "next";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";

export const metadata: Metadata = {
  title: "Token Commons — market theses, permanently on record",
  description:
    "A Solana market intelligence network. Every Take is an attributable, evidence-linked thesis with a declared horizon — and it is scored when that horizon ends.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-ink-950 text-ink-100 antialiased">
        <SiteHeader />
        <main className="mx-auto w-full max-w-6xl px-5 pb-24 pt-8">{children}</main>
        <footer className="border-t border-ink-800/80 py-8">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-5 text-xs text-ink-400 sm:flex-row sm:items-center sm:justify-between">
            <p>
              Market data by{" "}
              <a
                className="text-ink-200 underline decoration-ink-600 underline-offset-2 hover:text-ink-50"
                href="https://www.coingecko.com"
                target="_blank"
                rel="noreferrer noopener"
              >
                CoinGecko
              </a>
              . Every figure carries its retrieval time.
            </p>
            <p className="text-ink-500">
              Takes are opinions, not advice. Endorsement is not accuracy.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
