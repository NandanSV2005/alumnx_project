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

export interface ChatMessage {
  id: string;
  sender: MessageSender;
  timestamp: string;
  text?: string;
  attachment?: FileAttachment;
  found?: boolean;
  sources?: SourceCitation[];
  stages?: TokenUsage[];
  usage?: TokenUsage;
}
