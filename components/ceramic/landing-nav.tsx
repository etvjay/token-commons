"use client";

import { useEffect, useState } from "react";

/**
 * The landing page's own navigation.
 *
 * Client-side for one reason only: the bar gains a border and a blurred plate
 * once the page has scrolled. Nothing here decides what is on the page.
 *
 * The links are in-page anchors to the sections this page actually has, and the
 * feed link goes to `/tokens`, where the app's Take list now lives. There is no
 * sign-in control: signing in here is a wallet signature handled by the app's own
 * header, and a "Sign in" button that only navigated somewhere else would be a
 * control that does not do what it says.
 */
export function LandingNav() {
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <nav className="cj-nav" data-stuck={stuck ? "true" : "false"} aria-label="Sections">
      <div className="cj-nav-in">
        <a className="cj-brand" href="#top">
          <span className="cj-mark" aria-hidden="true" />
          Token Commons
        </a>
        <div className="cj-navlinks">
          <a href="#product">What it is</a>
          <a href="#universes">The cards</a>
          <a href="#feed">The feed</a>
          <a href="#basis">One share, two prices</a>
          <a href="#settlement">Settlement</a>
          <a href="#method">Verdicts</a>
          <a href="/docs">Docs</a>
        </div>
        <div className="cj-navright">
          {/* Labelled the feed, so it goes to the feed. It pointed at `/tokens`,
              which is Markets: a control that does not do what it says. */}
          <a className="cj-btn cj-btn-primary" href="/feed">
            Open the feed
          </a>
        </div>
      </div>
    </nav>
  );
}
