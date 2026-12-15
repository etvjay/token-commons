// Container health probe. Lives in the image so the check does not depend on
// curl or wget being installed in the runtime layer.
//
// Exits 0 when /api/health answers 200, non-zero otherwise. The body is never
// printed: it reports configuration state, and container logs are not a place
// for deployment details.

const port = process.env.PORT || "3000";
const url = `http://127.0.0.1:${port}/api/health`;

const timeout = setTimeout(() => {
  console.error("healthcheck: timed out");
  process.exit(1);
}, 5000);

try {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  clearTimeout(timeout);
  if (!res.ok) {
    console.error(`healthcheck: ${url} answered ${res.status}`);
    process.exit(1);
  }
  process.exit(0);
} catch (e) {
  clearTimeout(timeout);
  console.error(`healthcheck: ${url} unreachable (${e instanceof Error ? e.message : String(e)})`);
  process.exit(1);
}
