import json from './config.json' with { type: 'json' };

/** Prices are in US cents. */
export type Config = {
  models: Record<
    string,
    {
      /** Which adapter calls it. Optional only for tests that hand runAgent a model; providers.ts refuses a missing one. */
      provider?: string;
      /** Costs nothing, such as a local model. Both prices must then be 0. */
      free?: boolean;
      inputCentsPerMillion: number;
      outputCentsPerMillion: number;
      maxPromptTokens?: number;
    }
  >;
  agents: Record<string, { model: string; maxOutputTokens: number; timeoutMs: number; effort?: string }>;
};

export const config: Config = json;
