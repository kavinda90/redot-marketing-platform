// The Anthropic Messages API over plain fetch. One call is one request: no retries, no redirects.
import { ModelNotCharged, type Model } from './model';

const URL = 'https://api.anthropic.com/v1/messages';
// Not ANTHROPIC_API_KEY: Claude Code reads that one and would bill the dev agents to it.
const KEY = 'MARKETING_ANTHROPIC_API_KEY';
// Statuses at which the request was refused before any work was done.
const NOT_CHARGED = [400, 401, 402, 403, 404, 413, 429];

type Reply = {
  content: { type: string; text?: string }[];
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
};

export const anthropic = {
  paid: true,
  ready: (env: Record<string, string | undefined>) => Boolean(env[KEY]),
  connect:
    (env: Record<string, string | undefined>, fetch: typeof globalThis.fetch): Model =>
    async ({ model, system, messages, maxOutputTokens, effort, signal }) => {
      const response = await fetch(URL, {
        method: 'POST',
        redirect: 'manual',
        signal,
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': env[KEY]! },
        body: JSON.stringify({
          model,
          max_tokens: maxOutputTokens,
          system,
          messages,
          ...(effort ? { output_config: { effort } } : {}),
        }),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        const message = `Anthropic answered with status ${response.status}`;
        throw NOT_CHARGED.includes(response.status) ? new ModelNotCharged(message) : new Error(message);
      }
      const reply = (await response.json()) as Reply;
      // A refusal or a cut-off reply is unusable but billed, so it is an ordinary error.
      if (reply.stop_reason !== 'end_turn') throw new Error('Anthropic did not finish the reply');
      return {
        // Thinking blocks can come before the answer.
        text: reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''),
        inputTokens: reply.usage.input_tokens,
        outputTokens: reply.usage.output_tokens,
      };
    },
};
