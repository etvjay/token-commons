/**
 * Which version of the code is answering.
 *
 * Three sources, in order, and each one exists for a reason:
 *
 *   1. `APP_VERSION` lets an operator pin or override what a running container
 *      reports, for a canary or a fork of the image.
 *   2. `VERSION`, written at image build time from package.json, describes the
 *      artefact the process is actually running rather than whatever a runtime
 *      variable claims.
 *   3. `package.json`, so a checkout without a build still answers honestly.
 *
 * If none of them can be read the answer is "unknown". A health endpoint that
 * invented a plausible number would make a rollback look like it worked when it
 * did not, so this refuses to guess.
 */

export type ReadFile = (path: string) => string;

function versionFromJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : null;
  } catch {
    return null;
  }
}

export function resolveAppVersion(args: {
  readFile: ReadFile;
  /** Directory the version files are resolved against. */
  cwd: string;
  env: Record<string, string | undefined>;
  join?: (a: string, b: string) => string;
}): string {
  const fromEnv = args.env.APP_VERSION?.trim();
  if (fromEnv) return fromEnv;

  const join = args.join ?? ((a: string, b: string) => `${a.replace(/\/+$/, "")}/${b}`);

  try {
    const fromFile = args.readFile(join(args.cwd, "VERSION")).trim();
    if (fromFile) return fromFile;
  } catch {
    // No VERSION file: an unbuilt checkout, which package.json still covers.
  }

  try {
    const fromPackage = versionFromJson(args.readFile(join(args.cwd, "package.json")));
    if (fromPackage) return fromPackage;
  } catch {
    // Fall through to "unknown" rather than inventing one.
  }

  return "unknown";
}
