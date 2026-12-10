import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pg is a native-backed driver; keep it out of the bundler's module graph.
  serverExternalPackages: ["pg"],
  // /workspace holds a stray lockfile outside this repo; pin the root so
  // Turbopack does not infer the parent directory.
  turbopack: { root: __dirname },
};

export default nextConfig;
