import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  /*
   * Everything runs in this one app: pages and API routes, deployed together on
   * Vercel. No separate backend, no CORS, no second URL to configure.
   *
   * The preview this is served from is not localhost, and Next treats cross-origin
   * dev requests as untrusted unless told otherwise — the pattern list keeps the
   * sandbox preview working without weakening production, where it is ignored.
   */
  allowedDevOrigins: ['*.e2b.app', 'localhost:3000', '127.0.0.1:3000'],
  experimental: {
    // The handwriting renderer ships wasm + font bundles; keep them out of the
    // server bundle entirely (it is a client-only concern) and let webpack treat
    // the wasm as an asset rather than parsing it.
    serverSourceMaps: false,
  },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.experiments = { ...config.experiments, asyncWebAssembly: true };
    }
    return config;
  },
};

export default nextConfig;
