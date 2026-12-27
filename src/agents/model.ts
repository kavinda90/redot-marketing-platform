/** One call to a language model. The signal aborts when the agent's time limit passes. */
export type Model = (call: {
  model: string;
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  schema: object;
  maxOutputTokens: number;
  effort?: string;
  signal: AbortSignal;
}) => Promise<{ text: string; inputTokens: number; outputTokens: number }>;

/** Thrown by a Model only when it is certain the provider did not bill the call. */
export class ModelNotCharged extends Error {}
