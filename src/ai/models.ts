import type { ModelCall } from './agent.js';
import { providerFor } from './providers/index.js';
import type { AiCredentials } from './settings.js';

/**
 * The model client for an organization's credentials: Claude through
 * Anthropic's API, or a model behind an OpenAI-compatible API. Tests (and the
 * end-to-end suite) pass their own instead. See providers/ for what each can do.
 */
export function modelFor(creds: AiCredentials, override?: ((apiKey: string) => ModelCall) | undefined): ModelCall {
  return providerFor(creds, override).call;
}
