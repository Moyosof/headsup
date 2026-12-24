import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { openai } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';

const PROVIDERS: Record<string, { keyName: string; create: (id: string) => LanguageModel }> = {
  anthropic: { keyName: 'ANTHROPIC_API_KEY', create: (id) => anthropic(id) },
  google: { keyName: 'GOOGLE_GENERATIVE_AI_API_KEY', create: (id) => google(id) },
  openai: { keyName: 'OPENAI_API_KEY', create: (id) => openai(id) },
};

export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): LanguageModel {
  const name = env.MODEL_PROVIDER ?? '';
  const provider = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : undefined;
  if (!provider) {
    throw new Error(`Set MODEL_PROVIDER in .env to one of: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  if (!env.MODEL_ID) throw new Error('Set MODEL_ID in .env');
  if (!env[provider.keyName]) throw new Error(`Set ${provider.keyName} in .env`);
  return provider.create(env.MODEL_ID);
}
