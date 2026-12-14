import { Global, Module } from '@nestjs/common';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import {
  AI_EMBEDDINGS,
  AI_PROVIDER,
  type AiProvider,
  type EmbeddingProvider,
} from './ai-provider.js';
import { AnthropicProvider } from './providers/anthropic.provider.js';
import { DisabledAiProvider, DisabledEmbeddings } from './providers/disabled.provider.js';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider.js';

export function createAiProvider(config: AppConfig): AiProvider {
  switch (config.AI_PROVIDER) {
    case 'anthropic':
      return new AnthropicProvider({
        apiKey: config.AI_API_KEY,
        baseUrl: config.AI_BASE_URL,
        model: config.AI_CHAT_MODEL,
        effort: config.AI_EFFORT,
        fallbacks: config.AI_ANTHROPIC_FALLBACKS,
        maxOutputTokens: config.AI_MAX_OUTPUT_TOKENS,
        timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
      });
    case 'openai-compatible':
      return new OpenAiCompatibleProvider({
        baseUrl: config.AI_BASE_URL,
        apiKey: config.AI_API_KEY,
        chatModel: config.AI_CHAT_MODEL,
        embeddingModel: config.AI_EMBEDDING_MODEL,
        embeddingDimensions: config.AI_EMBEDDING_DIMENSIONS,
        timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
      });
    case 'disabled':
      return new DisabledAiProvider();
  }
}

export function createEmbeddings(config: AppConfig): EmbeddingProvider {
  if (config.AI_EMBEDDING_PROVIDER === 'disabled') return new DisabledEmbeddings();
  const p = new OpenAiCompatibleProvider({
    baseUrl: config.AI_EMBEDDING_BASE_URL || config.AI_BASE_URL,
    apiKey: config.AI_EMBEDDING_API_KEY || config.AI_API_KEY,
    chatModel: '',
    embeddingModel: config.AI_EMBEDDING_MODEL,
    embeddingDimensions: config.AI_EMBEDDING_DIMENSIONS,
    timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
  });
  return {
    enabled: true,
    model: config.AI_EMBEDDING_MODEL,
    dimensions: p.dimensions,
    embed: (r) => p.embed(r),
  };
}

/**
 * AI provider foundation (ADR-006, ADR-020): the chat provider and the embeddings endpoint, for
 * server-side modules only. Global, so any domain module can use AI without import cycles.
 */
@Global()
@Module({
  providers: [
    { provide: AI_PROVIDER, inject: [APP_CONFIG], useFactory: createAiProvider },
    { provide: AI_EMBEDDINGS, inject: [APP_CONFIG], useFactory: createEmbeddings },
  ],
  exports: [AI_PROVIDER, AI_EMBEDDINGS],
})
export class AiModule {}
