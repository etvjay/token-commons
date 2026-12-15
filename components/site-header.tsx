import Link from "next/link";
import { AuthButton } from "./auth-button";
import { NotificationBell } from "./notification-bell";
import { TokenSearch } from "./token-search";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-ink-800/80 bg-ink-950/85 backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-6 px-5 py-3">
        <Link href="/" className="group flex items-center gap-2.5">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-violet-500/15 text-violet-400 ring-1 ring-violet-500/30">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4 17V7m0 0h6m-6 0 6 10m0 0h6" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="19" cy="7" r="2" />
            </svg>
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink-50">
            Token<span className="text-violet-400">Commons</span>
          </span>
        </Link>

        <div className="flex items-center gap-3">
          <nav className="hidden items-center gap-1 text-[13px] text-ink-300 md:flex">
            <Link href="/tokens" className="rounded-md px-3 py-1.5 transition hover:bg-ink-800 hover:text-ink-50">
              Feed
            </Link>
            <Link href="/new" className="rounded-md px-3 py-1.5 transition hover:bg-ink-800 hover:text-ink-50">
              Write a Take
            </Link>
            <Link href="/wallet" className="rounded-md px-3 py-1.5 transition hover:bg-ink-800 hover:text-ink-50">
              Wallet
            </Link>
            <Link href="/vault" className="rounded-md px-3 py-1.5 transition hover:bg-ink-800 hover:text-ink-50">
              Vault
            </Link>
          </nav>
          <NotificationBell />
          <TokenSearch />
          <div className="h-4 w-px bg-ink-700" />
          <AuthButton />
        </div>
      </div>
    </header>
  );
}
