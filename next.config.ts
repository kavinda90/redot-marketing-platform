import type { NextConfig } from 'next';

// This folder, so that Next does not pick up a lockfile further up (the board's checkouts sit inside the main one).
const root = import.meta.dirname;

const config: NextConfig = {
  agentRules: false, // Next must not write agent instructions into the repo
  outputFileTracingRoot: root,
  turbopack: { root },
};

export default config;
