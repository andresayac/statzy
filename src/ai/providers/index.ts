import type { ModelCall } from '../agent.js';
import type { AiCredentials, AiProvider } from '../settings.js';
import { anthropicModel } from './anthropic.js';
import { capabilitiesOf, type ModelCapabilities } from './capabilities.js';
import { openAiCompatibleModel } from './openai-compatible.js';

export { capabilitiesOf, type ModelCapabilities };

export interface ModelProvider {
  kind: AiProvider;
  call: ModelCall;
  capabilities: ModelCapabilities;
}

/** The client for an organization's credentials. Tests (and the end-to-end suite) pass their own model instead. */
export function providerFor(creds: AiCredentials, override?: ((apiKey: string) => ModelCall) | undefined): ModelProvider {
  const call = override
    ? override(creds.apiKey)
    : creds.provider === 'openai'
      ? openAiCompatibleModel({ baseUrl: creds.baseUrl ?? '', apiKey: creds.apiKey, server: creds.server, maxOutputTokens: creds.maxOutputTokens })
      : anthropicModel(creds.apiKey);
  return { kind: creds.provider, call, capabilities: capabilitiesOf(creds.provider) };
}
