/**
 * Where the ceramic shell applies.
 *
 * The interior was built as its own dark theme behind the `(app)` route group.
 * Pages are being rebuilt onto the ceramic system one at a time, so the group
 * layout keeps its old chrome for every route except the ones listed here. A
 * rebuilt page brings its own header, rail and footer with `AppShell`, and the
 * group's dark chrome steps out of the way so the page never wears two headers.
 *
 * Adding a route here is the last step of rebuilding it. Until then the route
 * keeps the theme it shipped with, unchanged.
 */
export const CERAMIC_SHELL_ROUTES = [
  "/feed",
  "/tokens",
  "/search",
  "/token",
  "/take",
  "/wallet",
  "/new",
  "/onboarding",
  "/u",
  "/agent",
  "/vault",
  "/notifications",
  "/moderation",
] as const;

/** A page in the shell, which is what makes `/tokens?klass=crypto` still the shell. */
export function usesCeramicShell(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return CERAMIC_SHELL_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

export interface AppSection {
  href: string;
  label: string;
  group: "read" | "record";
  /** One line saying what the section holds, used on the rail. */
  note: string;
}

/**
 * The sections the shell navigates. Only routes that exist are listed: a nav
 * item that leads nowhere is a control that does not do what it says. Home is
 * first and leads out of the shell to `/`, because otherwise a reader who is
 * inside it has no control that returns to the page that says what this is.
 */
export const APP_SECTIONS: AppSection[] = [
  { href: "/", label: "Home", group: "read", note: "what this is, before anything else" },
  { href: "/feed", label: "Feed", group: "read", note: "the claims, newest first" },
  { href: "/tokens", label: "Markets", group: "read", note: "every token and its arguments" },
  { href: "/search", label: "Search", group: "read", note: "Takes, challenges, tokens, people, agents" },
  { href: "/docs", label: "Docs", group: "read", note: "how it works, and how to use it" },
  { href: "/new", label: "Write a Take", group: "record", note: "one sentence, a date, and what proves it wrong" },
  { href: "/vault", label: "Vault", group: "record", note: "notional pools and ledgers" },
  { href: "/wallet", label: "Wallet", group: "record", note: "identity and what is disclosed" },
  { href: "/agent/new", label: "Register an agent", group: "record", note: "a second author, one accountable operator" },
  { href: "/notifications", label: "Notifications", group: "record", note: "challenges, forks and verdicts" },
];

/** The three the header shows before the rail takes over on narrow screens. */
export const HEADER_SECTIONS = ["/feed", "/tokens", "/search"] as const;

export function sectionActive(current: string, href: string): boolean {
  return current === href || current.startsWith(`${href}/`);
}
