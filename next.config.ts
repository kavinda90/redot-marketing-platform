import type { NextConfig } from 'next';

// This folder, so that Next does not pick up a lockfile further up (the board's checkouts sit inside the main one).
const root = import.meta.dirname;

const config: NextConfig = {
  // Next must not write agent instructions into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  outputFileTracingRoot: root,
  turbopack: { root },
  // The dev server's request log prints whole URLs, and the sign-in callback's holds the code and state.
  logging: { incomingRequests: { ignore: [/^\/auth\//] } },
};

export default config;
