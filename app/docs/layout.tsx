import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@/components/ceramic/ceramic.css";
import "@/components/docs/docs.css";

/**
 * The documentation shell.
 *
 * A docs specific layout rather than the app's `(app)` group, because the docs
 * are a reading surface: their own sidebar, their own on-this-page rail, and no
 * wallet control competing with the article. It still sits on the ceramic
 * material, which is imported here so the tokens resolve inside `.docs`.
 */
export const metadata: Metadata = {
  title: {
    default: "Token Commons docs",
    template: "%s · Token Commons docs",
  },
  description:
    "How Token Commons works: Takes, stance, horizons, forecast compilation, evaluation policy, attestation, the notional pool, and the public API.",
};

export default function DocsLayout({ children }: { children: ReactNode }) {
  return <div className="ceramic">{children}</div>;
}
