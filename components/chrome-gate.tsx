"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { usesCeramicShell } from "@/lib/shell-routes";

/**
 * Keeps the interior's original dark frame on the routes that still wear it.
 *
 * The `(app)` group shipped with one header, one main column and one footer for
 * every page in it. Pages are moving onto the ceramic shell one at a time, and a
 * rebuilt page brings its own chrome: two headers and two `<main>` elements on
 * one document is not a transitional look, it is broken markup.
 *
 * So the frame renders for every route except the ones listed in
 * `CERAMIC_SHELL_ROUTES`. That list shrinks as pages are rebuilt, and its entries
 * leave with the page that no longer needs them. A page that has not been rebuilt
 * keeps exactly the chrome it shipped with.
 */
export function ChromeGate({
  header,
  footer,
  children,
}: {
  header: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  if (usesCeramicShell(pathname)) return <>{children}</>;
  return (
    <>
      {header}
      <main className="mx-auto w-full max-w-6xl px-5 pb-24 pt-8">{children}</main>
      {footer}
    </>
  );
}
