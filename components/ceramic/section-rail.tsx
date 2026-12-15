import Link from "next/link";
import { APP_SECTIONS, sectionActive } from "@/lib/shell-routes";
import { RailDisclosure } from "./rail-disclosure";

const GROUPS: { key: "read" | "record"; label: string }[] = [
  { key: "read", label: "Reading" },
  { key: "record", label: "Your record" },
];

/**
 * The persistent section rail.
 *
 * It says where the reader is (`aria-current="page"`) and what sits behind each
 * link, because a list of five labels is not orientation. The current page is
 * passed in rather than read with `usePathname`, so the active state is correct
 * in the server-rendered HTML and cannot differ from the response on hydration.
 */
export function SectionRail({ current }: { current: string }) {
  return (
    <aside className="cja-rail">
      <RailDisclosure label="Sections">
        {GROUPS.map((group) => (
          <div className="cja-rail-group" key={group.key}>
            <p className="cja-rail-head">{group.label}</p>
            <ul className="cja-rail-list">
              {APP_SECTIONS.filter((section) => section.group === group.key).map((section) => {
                const active = sectionActive(current, section.href);
                return (
                  <li key={section.href}>
                    <Link
                      href={section.href}
                      className="cja-rail-link"
                      aria-current={active ? "page" : undefined}
                    >
                      <span className="cja-rail-label">{section.label}</span>
                      <span className="cja-rail-note">{section.note}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        <p className="cja-rail-foot">
          Takes are opinions, not advice. Endorsement is not accuracy, and no figure here is a promise.
        </p>
      </RailDisclosure>
    </aside>
  );
}
