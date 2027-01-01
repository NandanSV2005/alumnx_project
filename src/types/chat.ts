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

export interface VerifiedSkillMatch {
  skill: string;
  proofLine: string;
}

export interface RankedJobRecommendation {
  title: string;
  company: string;
  experienceText: string;
  location: string;
  workMode?: 'remote' | 'hybrid' | 'office' | 'unknown';
  applyUrl: string | null;
  score: number | null;
  experienceEligible: boolean;
  matchedSkills: VerifiedSkillMatch[];
  missingSkills: string[];
  highlightType: 'experience' | 'projects';
  highlights: string[];
}

export interface UpskillingRecommendation {
  reason: string;
  courseName: string | null;
  coveredSkills?: string[];
  details: string;
  page: number | null;
  suggestedSkills?: string[];
  suggestedProjects?: string[];
}

export interface ResumeSummary {
  skillsCount: number;
  experienceLevel: 'fresher' | 'early' | 'mid' | 'senior';
  experienceYears: number;
  projectsCount: number;
  topSkills: string[];
}

export type FeedbackValue = 'happy' | 'neutral' | 'not_happy';
export type SentimentSource = 'Human provided' | 'AI evaluated' | 'Not evaluated';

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
  humanFeedback?: FeedbackValue;
  aiReactionSentiment?: FeedbackValue;
  aiQuestionSentiment?: FeedbackValue;
  resumeSummary?: ResumeSummary;
  jobRecommendations?: RankedJobRecommendation[];
  upskilling?: UpskillingRecommendation | null;
}
