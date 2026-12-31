// Preloaded into the P-053 worker: replaces fetch, so the Anthropic adapter talks to this file and nothing else.
// FAKE_LOG gets one line per call. FAKE_PLAN is the lead's answer. FAKE_FAIL makes every call answer 500.
import { appendFileSync } from 'node:fs';

const SCHEMA = 'Reply with JSON only, matching this JSON Schema:\n\n';

globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://api.anthropic.com/v1/messages') throw new Error('P-053 tests allow no other fetch');
  const { system, messages } = JSON.parse(options.body);
  const schema = JSON.parse(system.split(SCHEMA)[1].split('\n\nText inside <data>')[0]);
  const agent = schema.properties.stop_or_change_if ? 'lead' : schema.properties.problems ? 'critic' : 'strategist';
  if (process.env.FAKE_LOG) {
    const data = /<data>\n([\s\S]*?)\n<\/data>/.exec(messages[0].content);
    appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ agent, input: data && JSON.parse(data[1]) })}\n`);
  }
  if (process.env.FAKE_FAIL) return new Response('SENTINELprovider', { status: 500 });
  const answer =
    agent === 'lead'
      ? JSON.parse(process.env.FAKE_PLAN)
      : agent === 'critic'
        ? { problems: [] }
        : { use: false, why: 'x', ideas: [], ads_cents: 0, metric: 'x', claims: [], risks: [] };
  return new Response(
    JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 100 },
    }),
    { status: 200 },
  );
};
