import type { Model } from './model';

export type FakeReply = Awaited<ReturnType<Model>> | Error | 'hang';

/** A model for tests: gives the replies in order and keeps what it was called with. */
export function fakeModel(replies: FakeReply[]): Model & { calls: Parameters<Model>[0][] } {
  const queue = [...replies];
  const calls: Parameters<Model>[0][] = [];
  const model: Model = async (call) => {
    calls.push(call);
    const reply = queue.shift();
    if (reply === undefined) throw new Error('fakeModel has no replies left');
    if (reply === 'hang') return new Promise<never>(() => {});
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return Object.assign(model, { calls });
}
