import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Ship only the traced server plus the modules it actually imports. The image
  // then carries no build toolchain and no dev dependencies, which is what lets
  // the runtime layer be a plain Node base image.
  output: "standalone",
  // pg is a native-backed driver; keep it out of the bundler's module graph.
  serverExternalPackages: ["pg"],
  // /workspace holds a stray lockfile outside this repo; pin the root so
  // Turbopack does not infer the parent directory.
  turbopack: { root: __dirname },
};

export default nextConfig;
