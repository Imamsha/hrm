/** AI platform and HR assistant (Phase 12a, ADR-020). */

export type AiProviderId = 'disabled' | 'anthropic' | 'openai-compatible';

/** What the deployment and the organization allow, for the current user. */
export interface AiStatus {
  provider: AiProviderId;
  model: string | null;
  /** An embeddings endpoint is configured (semantic search on top of keyword search). */
  embeddings: boolean;
  /** An administrator has turned AI on for this organization. */
  organizationEnabled: boolean;
  canUse: boolean;
  canManage: boolean;
  dailyMessageLimit: number | null;
  messagesToday: number;
}

export interface AiSettings {
  enabled: boolean;
  dailyMessageLimit: number | null;
  monthlyTokenLimit: number | null;
  redactPii: boolean;
  updatedAt: string | null;
}

export type KnowledgeSourceType = 'LIBRARY_DOCUMENT' | 'KB_ARTICLE';
export type KnowledgeSourceStatus = 'INDEXED' | 'NO_TEXT' | 'FAILED';

export interface KnowledgeSourceItem {
  id: string;
  sourceType: KnowledgeSourceType;
  sourceId: string;
  title: string;
  status: KnowledgeSourceStatus;
  chunks: number;
  embedded: boolean;
  error: string | null;
  indexedAt: string;
}

export interface AiCitation {
  /** The marker used in the answer text, e.g. "S1" for [S1]. */
  ref: string;
  sourceType: KnowledgeSourceType;
  sourceId: string;
  title: string;
}

export type AiToolOutcome = 'OK' | 'DENIED' | 'INVALID' | 'ERROR';

export interface AiToolUse {
  tool: string;
  outcome: AiToolOutcome;
}

export type AiMessageStatus = 'OK' | 'REFUSED' | 'ERROR' | 'LIMITED';

export interface AiMessageItem {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  citations: AiCitation[];
  tools: AiToolUse[];
  status: AiMessageStatus;
  createdAt: string;
}

export interface AiConversationItem {
  id: string;
  title: string;
  model: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiConversationDetails extends AiConversationItem {
  messages: AiMessageItem[];
  /** False when the conversation is full or was started with another provider/model. */
  canContinue: boolean;
}

export interface AiUsageRow {
  key: string;
  label: string;
  calls: number;
  tokens: number;
  cost: string | null;
}

export interface AiUsageSummary {
  month: string;
  currency: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: string | null;
  limited: number;
  refused: number;
  errors: number;
  monthlyTokenLimit: number | null;
  byFeature: AiUsageRow[];
  byUser: AiUsageRow[];
  byDay: { date: string; calls: number; tokens: number }[];
}
