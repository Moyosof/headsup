// The model for `npm run agent`. It uses the project's existing Gemini setup: MODEL_PROVIDER, MODEL_ID and
// GOOGLE_GENERATIVE_AI_API_KEY, from the environment or from packages/market-agent/.env. The key goes only
// to Google's client. It is never printed, saved or passed on.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createGoogleGenerativeAI } from '@ai-sdk/google';

const ENV_FILE = new URL('../../market-agent/.env', import.meta.url);
const NEEDED = ['MODEL_PROVIDER', 'MODEL_ID', 'GOOGLE_GENERATIVE_AI_API_KEY'] as const;
type Settings = Partial<Record<(typeof NEEDED)[number], string | undefined>>;

export class NoModel extends Error {
  override name = 'NoModel';
}

export function settingsFrom(env: NodeJS.ProcessEnv, file: URL | string = ENV_FILE): Settings {
  let saved: NodeJS.Dict<string> = {};
  try {
    saved = parseEnv(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return Object.fromEntries(NEEDED.map((name) => [name, env[name] || saved[name]]));
}

export function modelFrom(settings: Settings) {
  const missing = NEEDED.filter((name) => !settings[name]);
  if (missing.length || settings.MODEL_PROVIDER !== 'google') {
    throw new NoModel(
      'The AI agent needs a Gemini key, and it is not set up. ' +
        (missing.length ? `Missing: ${missing.join(', ')}. ` : 'MODEL_PROVIDER must be "google". ') +
        'Set them in your shell or in packages/market-agent/.env. Nothing was bought. "npm run demo" works without a key.',
    );
  }
  const model = createGoogleGenerativeAI({ apiKey: settings.GOOGLE_GENERATIVE_AI_API_KEY! })(settings.MODEL_ID!);
  return { name: `${settings.MODEL_PROVIDER}/${settings.MODEL_ID}`, model };
}
