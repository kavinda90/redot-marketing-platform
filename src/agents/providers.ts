// Chooses the adapter from the provider of each call's model. A new provider is one adapter in this list.
import { anthropic } from './anthropic';
import { config as defaultConfig, type Config } from './config';
import { ModelNotCharged, type Model } from './model';

type Env = Record<string, string | undefined>;
export interface Adapter {
  /** Whether calls cost money. A model on a paid provider cannot be marked free. */
  paid: boolean;
  ready(env: Env): boolean;
  connect(env: Env, fetch: typeof globalThis.fetch): Model;
}
interface Options {
  config?: Config;
  env?: Env;
  fetch?: typeof globalThis.fetch;
  adapters?: Record<string, Adapter>;
}

const own = <T>(record: Record<string, T>, key: string) => (Object.hasOwn(record, key) ? record[key] : undefined);

function find(model: string, { config = defaultConfig, env = process.env, adapters = { anthropic } }: Options) {
  const entry = own(config.models, model);
  const adapter = entry?.provider === undefined ? undefined : own(adapters, entry.provider);
  if (!adapter || (entry!.free && adapter.paid)) return { problem: 'bad_provider' as const };
  return adapter.ready(env) ? { adapter } : { problem: 'not_set_up' as const };
}

/** What stops this agent from calling its model, if anything. */
export function agentProblem(agent: string, options: Options = {}) {
  const config = options.config ?? defaultConfig;
  return find(own(config.agents, agent)?.model ?? '', options).problem;
}

/** One Model for every provider. */
export function configuredModel(options: Options = {}): Model {
  return async (call) => {
    const found = find(call.model, options);
    if (!found.adapter) throw new ModelNotCharged(found.problem);
    return found.adapter.connect(options.env ?? process.env, options.fetch ?? globalThis.fetch)(call);
  };
}
