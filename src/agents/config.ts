import json from './config.json' with { type: 'json' };

/** Prices are in US cents. */
export type Config = {
  models: Record<string, { inputCentsPerMillion: number; outputCentsPerMillion: number }>;
  agents: Record<string, { model: string; maxOutputTokens: number; timeoutMs: number }>;
};

export const config: Config = json;
