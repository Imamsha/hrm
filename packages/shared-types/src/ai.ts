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

// ---------------------------------------------------------------------------------- Phase 12b

/** Every AI task returns a suggestion for a person to review (ADR-021); nothing is saved. */
export interface AiSuggestion<T> {
  suggestion: T;
  model: string;
  promptVersion: string;
}

export interface ResumeParseSuggestion {
  firstName: string | null;
  lastName: string | null;
  /** Found locally in the document, never sent to the provider. */
  email: string | null;
  phone: string | null;
  currentCompany: string | null;
  currentTitle: string | null;
  totalExperienceMonths: number | null;
  location: string | null;
  skills: string[];
  summary: string;
}

export interface CandidateMatchInsight {
  summary: string;
  matchedSkills: string[];
  missingSkills: string[];
  strengths: string[];
  interviewQuestions: string[];
}

export interface JobDescriptionDraft {
  description: string;
  requirements: string;
}

export interface ReceiptSuggestion {
  merchant: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  currency: string | null;
  /** Decimal string in the receipt's currency. */
  amount: string | null;
  description: string | null;
  categoryId: string | null;
  notes: string[];
}

export interface TicketTriageSuggestion {
  categoryId: string | null;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  reason: string;
}

export interface ReplyDraft {
  reply: string;
  sources: AiCitation[];
}

export interface WritingCheck {
  suggestion: string;
  flags: { excerpt: string; issue: 'VAGUE' | 'PERSONALITY' | 'BIAS' | 'TONE'; reason: string }[];
}

export interface GoalIdea {
  title: string;
  description: string;
  measureTarget: string | null;
  unit: string | null;
}

export interface SurveyThemes {
  responsesAnalysed: number;
  themes: {
    theme: string;
    sentiment: 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'NEUTRAL';
    approximateCount: number;
    /** Paraphrased, never a verbatim answer. */
    example: string;
  }[];
}

export interface InsightGroupItem {
  department: string;
  hidden: boolean;
  headcount: number | null;
  joiners: number | null;
  leavers: number | null;
  attritionPercent: string | null;
  leaveDaysPerPerson: string | null;
}

/** Aggregate-only workforce figures; groups below `minGroup` are merged or hidden. */
export interface WorkforceInsightsItem {
  from: string;
  to: string;
  minGroup: number;
  headcountStart: number;
  headcountEnd: number;
  joiners: number;
  leavers: number;
  attritionPercent: string | null;
  leaveDaysPerPerson: string | null;
  byDepartment: InsightGroupItem[];
  hiring: {
    applications: number;
    hired: number;
    rejected: number;
    inProgress: number;
    hireRatePercent: string | null;
  };
  helpdesk: { opened: number; resolved: number; medianResolutionHours: number | null };
}

export interface InsightsNarrative {
  highlights: string[];
  questions: string[];
  followUps: string[];
}
