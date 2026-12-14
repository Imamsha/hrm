import { AppException } from '../../../common/http/app.exception.js';
import type {
  AiExtractResult,
  AiProvider,
  AiTurnResult,
  ChatResult,
  EmbeddingProvider,
  EmbeddingResult,
} from '../ai-provider.js';

const notConfigured = () =>
  AppException.serviceUnavailable('AI features are not configured for this deployment');

/** Used when no provider is configured. Fails explicitly; never fabricates AI output. */
export class DisabledAiProvider implements AiProvider {
  readonly id = 'disabled';
  readonly enabled = false;
  readonly model = null;
  readonly readsPdf = false;

  chat(): Promise<ChatResult> {
    return Promise.reject(notConfigured());
  }

  embed(): Promise<EmbeddingResult> {
    return Promise.reject(notConfigured());
  }

  runTurn(): Promise<AiTurnResult> {
    return Promise.reject(notConfigured());
  }

  extract(): Promise<AiExtractResult> {
    return Promise.reject(notConfigured());
  }
}

/** No embeddings endpoint: retrieval falls back to keyword search. */
export class DisabledEmbeddings implements EmbeddingProvider {
  readonly enabled = false;
  readonly model = null;
  readonly dimensions = 0;

  embed(): Promise<EmbeddingResult> {
    return Promise.reject(notConfigured());
  }
}
