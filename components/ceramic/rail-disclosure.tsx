"use client";

import { useState, type ReactNode } from "react";

/**
 * The rail's disclosure control.
 *
 * Below 1024 the section rail collapses to this button so the feed keeps the
 * measure. Above it, CSS shows the panel and hides the button, so the same markup
 * serves both widths and nothing has to be measured in JavaScript.
 *
 * The panel is server-rendered markup passed in as children: the toggle decides
 * whether it is on screen, never what it says.
 */
export function RailDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = "cja-rail-body";
  return (
    <div className="cja-rail">
      <button
        type="button"
        className="cja-rail-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{label}</span>
        <span className="cja-rail-sign" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>
      <nav id={id} className="cja-rail-body" data-open={open ? "true" : "false"} aria-label={label}>
        {children}
      </nav>
    </div>
  );
}
