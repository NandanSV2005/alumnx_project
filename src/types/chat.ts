export type MessageSender = 'user' | 'bot';

export interface FileAttachment {
  name: string;
  size: number;
  extension: '.pdf' | '.docx';
}

export interface SourceCitation {
  page: number;
  quote: string;
}

export interface TokenUsage {
  stage: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ConversationTotals {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  queryCount: number;
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lastMessagePreview: string;
  totals: ConversationTotals;
}

export interface ChatMessage {
  id: string;
  sender: MessageSender;
  timestamp: string;
  createdAt?: number;
  text?: string;
  attachment?: FileAttachment;
  found?: boolean;
  sources?: SourceCitation[];
  stages?: TokenUsage[];
  usage?: TokenUsage;
  intent?: string;
  questionType?: string;
  sentiment?: string;
}
