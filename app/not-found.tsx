import { AppShell } from "@/components/ceramic/app-shell";
import { NotFoundBody } from "@/components/ceramic/not-found-body";

/**
 * The 404 for the whole document.
 *
 * It lives at the root because a 404 is not a page: it is the absence of one,
 * and a reader can arrive at it from any route. Rendering it from a segment
 * `not-found.tsx` inside `(app)` produced an empty document on this Next
 * version, so every unknown route now renders this one, on the ceramic floor,
 * with the same header and rail as the page the reader was looking for.
 */
export default function NotFound() {
  return (
    <AppShell current="">
      <NotFoundBody />
    </AppShell>
  );
}
