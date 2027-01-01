import { getAdminDb } from './firebaseAdmin.js';
import type {
  ChatAnswerResult,
  HistoryItem,
  SourceCitation,
  TokenUsage,
} from './gemini.js';
import {
  getJobDedupeKey,
  type RankedJobRecommendation,
  type SavedResumeProfileSummary,
  type UpskillingRecommendation,
} from './jobRanker.js';
import type { ResumeProfile } from './resume.js';

const RATE_LIMIT_MAX_MESSAGES = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_SERVER_HISTORY = 8;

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

export interface StoredAttachment {
  name: string;
  size: number;
  extension: '.pdf' | '.docx';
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

export function mapRouterSentiment(raw?: string): FeedbackValue | null {
  if (!raw) return null;
  const lower = raw.toLowerCase().trim();
  if (lower === 'positive' || lower === 'happy') return 'happy';
  if (lower === 'neutral') return 'neutral';
  if (lower === 'negative' || lower === 'not_happy') return 'not_happy';
  return null;
}

export interface StoredMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  createdAt: number;
  attachment?: StoredAttachment;
  found?: boolean;
  sources?: SourceCitation[];
  stages?: TokenUsage[];
  usage?: TokenUsage;
  intent?: string;
  questionType?: string;
  sentiment?: string;
  humanFeedback?: FeedbackValue;
  humanFeedbackAt?: number;
  aiReactionSentiment?: FeedbackValue;
  aiQuestionSentiment?: FeedbackValue;
  resumeSummary?: ResumeSummary;
  jobRecommendations?: RankedJobRecommendation[];
  upskilling?: UpskillingRecommendation | null;
}

function emptyTotals(): ConversationTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    queryCount: 0,
  };
}

function addUsageToTotals(
  current: ConversationTotals,
  usage: TokenUsage
): ConversationTotals {
  return {
    inputTokens: current.inputTokens + usage.inputTokens,
    outputTokens: current.outputTokens + usage.outputTokens,
    thinkingTokens: current.thinkingTokens + usage.thinkingTokens,
    totalTokens: current.totalTokens + usage.totalTokens,
    estimatedCostUsd: Number(
      (current.estimatedCostUsd + usage.estimatedCostUsd).toFixed(6)
    ),
    queryCount: current.queryCount + 1,
  };
}

function parseTotals(raw: unknown): ConversationTotals {
  if (!raw || typeof raw !== 'object') return emptyTotals();
  const r = raw as Record<string, unknown>;
  return {
    inputTokens: typeof r.inputTokens === 'number' ? r.inputTokens : 0,
    outputTokens: typeof r.outputTokens === 'number' ? r.outputTokens : 0,
    thinkingTokens: typeof r.thinkingTokens === 'number' ? r.thinkingTokens : 0,
    totalTokens: typeof r.totalTokens === 'number' ? r.totalTokens : 0,
    estimatedCostUsd:
      typeof r.estimatedCostUsd === 'number' ? r.estimatedCostUsd : 0,
    queryCount: typeof r.queryCount === 'number' ? r.queryCount : 0,
  };
}

function truncate(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function userChatsCollection(uid: string) {
  return getAdminDb().collection('users').doc(uid).collection('chats');
}

function chatDocRef(uid: string, chatId: string) {
  return userChatsCollection(uid).doc(chatId);
}

function chatMessagesCollection(uid: string, chatId: string) {
  return chatDocRef(uid, chatId).collection('messages');
}

export async function checkAndConsumeRateLimit(
  uid: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const db = getAdminDb();
  const rateLimitRef = db
    .collection('users')
    .doc(uid)
    .collection('rateLimits')
    .doc('chat');

  return db.runTransaction(async (tx) => {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const snap = await tx.get(rateLimitRef);
    const data = snap.data() as { timestamps?: unknown } | undefined;

    const existing = Array.isArray(data?.timestamps)
      ? data.timestamps.filter(
          (ts): ts is number => typeof ts === 'number' && ts > cutoff
        )
      : [];

    if (existing.length >= RATE_LIMIT_MAX_MESSAGES) {
      const oldestInWindow = Math.min(...existing);
      const retryAfterMs = Math.max(1000, oldestInWindow + RATE_LIMIT_WINDOW_MS - now);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    const updated = [...existing, now];
    tx.set(
      rateLimitRef,
      {
        timestamps: updated,
        updatedAt: now,
      },
      { merge: true }
    );

    return {
      allowed: true,
      retryAfterSeconds: 0,
    };
  });
}

export async function listUserChats(uid: string): Promise<ChatSummary[]> {
  const snap = await userChatsCollection(uid)
    .orderBy('updatedAt', 'desc')
    .limit(50)
    .get();

  return snap.docs.map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      title: typeof data.title === 'string' && data.title ? data.title : 'New chat',
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
      lastMessagePreview:
        typeof data.lastMessagePreview === 'string' ? data.lastMessagePreview : '',
      totals: parseTotals(data.totals),
    };
  });
}

export async function createUserChat(
  uid: string,
  title = 'New chat'
): Promise<ChatSummary> {
  const now = Date.now();
  const ref = userChatsCollection(uid).doc();
  const summary: ChatSummary = {
    id: ref.id,
    title,
    createdAt: now,
    updatedAt: now,
    lastMessagePreview: '',
    totals: emptyTotals(),
  };

  await ref.set({
    title: summary.title,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    lastMessagePreview: summary.lastMessagePreview,
    totals: summary.totals,
  });

  return summary;
}

export async function getUserChatWithMessages(
  uid: string,
  chatId: string
): Promise<{ chat: ChatSummary; messages: StoredMessage[] } | null> {
  const ref = chatDocRef(uid, chatId);
  const chatSnap = await ref.get();
  if (!chatSnap.exists) {
    return null;
  }

  const data = chatSnap.data() ?? {};
  const msgSnap = await chatMessagesCollection(uid, chatId)
    .orderBy('createdAt', 'asc')
    .get();

  const messages: StoredMessage[] = msgSnap.docs.map((doc) => {
    const m = doc.data();
    return {
      id: doc.id,
      sender: m.sender === 'bot' ? 'bot' : 'user',
      text: typeof m.text === 'string' ? m.text : '',
      createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
      ...(typeof m.found === 'boolean' ? { found: m.found } : {}),
      ...(Array.isArray(m.sources) ? { sources: m.sources as SourceCitation[] } : {}),
      ...(Array.isArray(m.stages) ? { stages: m.stages as TokenUsage[] } : {}),
      ...(m.usage && typeof m.usage === 'object' ? { usage: m.usage as TokenUsage } : {}),
      ...(typeof m.intent === 'string' ? { intent: m.intent } : {}),
      ...(typeof m.questionType === 'string' ? { questionType: m.questionType } : {}),
      ...(typeof m.sentiment === 'string' ? { sentiment: m.sentiment } : {}),
      ...(m.humanFeedback === 'happy' ||
      m.humanFeedback === 'neutral' ||
      m.humanFeedback === 'not_happy'
        ? { humanFeedback: m.humanFeedback as FeedbackValue }
        : {}),
      ...(typeof m.humanFeedbackAt === 'number'
        ? { humanFeedbackAt: m.humanFeedbackAt }
        : {}),
      ...(m.aiReactionSentiment === 'happy' ||
      m.aiReactionSentiment === 'neutral' ||
      m.aiReactionSentiment === 'not_happy'
        ? { aiReactionSentiment: m.aiReactionSentiment as FeedbackValue }
        : {}),
      ...(m.aiQuestionSentiment === 'happy' ||
      m.aiQuestionSentiment === 'neutral' ||
      m.aiQuestionSentiment === 'not_happy'
        ? { aiQuestionSentiment: m.aiQuestionSentiment as FeedbackValue }
        : {}),
      ...(m.attachment && typeof m.attachment === 'object'
        ? { attachment: m.attachment as StoredAttachment }
        : {}),
      ...(m.resumeSummary && typeof m.resumeSummary === 'object'
        ? { resumeSummary: m.resumeSummary as ResumeSummary }
        : {}),
      ...(Array.isArray(m.jobRecommendations)
        ? { jobRecommendations: m.jobRecommendations as RankedJobRecommendation[] }
        : {}),
      ...(m.upskilling && typeof m.upskilling === 'object'
        ? { upskilling: m.upskilling as UpskillingRecommendation }
        : {}),
    };
  });

  // Use stored totals (which also include any failed-call usage), falling back to message sum if missing
  let storedTotals = parseTotals(data.totals);
  if (storedTotals.queryCount === 0) {
    for (const msg of messages) {
      if (msg.usage) {
        storedTotals = addUsageToTotals(storedTotals, msg.usage);
      }
    }
  }

  const chat: ChatSummary = {
    id: chatSnap.id,
    title: typeof data.title === 'string' && data.title ? data.title : 'New chat',
    createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
    updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
    lastMessagePreview:
      typeof data.lastMessagePreview === 'string' ? data.lastMessagePreview : '',
    totals: storedTotals,
  };

  return { chat, messages };
}

export async function deleteUserChat(
  uid: string,
  chatId: string
): Promise<boolean> {
  const ref = chatDocRef(uid, chatId);
  const snap = await ref.get();
  if (!snap.exists) {
    return false;
  }

  const db = getAdminDb();
  const messagesRef = chatMessagesCollection(uid, chatId);

  // Delete all messages in batches of 400
  while (true) {
    const batchSnap = await messagesRef.limit(400).get();
    if (batchSnap.empty) break;
    const batch = db.batch();
    for (const doc of batchSnap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
  }

  await ref.delete();
  return true;
}

export async function ensureUserChatExists(
  uid: string,
  chatId: string
): Promise<boolean> {
  const snap = await chatDocRef(uid, chatId).get();
  return snap.exists;
}

export async function loadRecentHistoryWithLastBot(
  uid: string,
  chatId: string,
  limit = MAX_SERVER_HISTORY
): Promise<{ history: HistoryItem[]; lastBotMessageId: string | null }> {
  const snap = await chatMessagesCollection(uid, chatId)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();

  let lastBotMessageId: string | null = null;
  for (const doc of snap.docs) {
    if (doc.data().sender === 'bot') {
      lastBotMessageId = doc.id;
      break;
    }
  }

  const items: HistoryItem[] = [];
  for (const doc of snap.docs.reverse()) {
    const m = doc.data();
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    if (!text) continue;
    items.push({
      role: m.sender === 'bot' ? 'assistant' : 'user',
      text,
    });
  }

  return { history: items, lastBotMessageId };
}

export async function loadRecentHistory(
  uid: string,
  chatId: string,
  limit = MAX_SERVER_HISTORY
): Promise<HistoryItem[]> {
  const { history } = await loadRecentHistoryWithLastBot(uid, chatId, limit);
  return history;
}

export async function saveUserMessage(
  uid: string,
  chatId: string,
  text: string
): Promise<StoredMessage> {
  const now = Date.now();
  const msgRef = chatMessagesCollection(uid, chatId).doc();
  const message: StoredMessage = {
    id: msgRef.id,
    sender: 'user',
    text,
    createdAt: now,
  };

  const cRef = chatDocRef(uid, chatId);
  const db = getAdminDb();

  await db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(cRef);
    const currentTitle = chatSnap.data()?.title;
    const shouldSetTitle =
      typeof currentTitle !== 'string' ||
      currentTitle.trim().length === 0 ||
      currentTitle === 'New chat';

    tx.set(msgRef, {
      sender: 'user',
      text,
      createdAt: now,
    });

    tx.set(
      cRef,
      {
        ...(shouldSetTitle ? { title: truncate(text, 48) } : {}),
        updatedAt: now,
        lastMessagePreview: truncate(text, 80),
      },
      { merge: true }
    );
  });

  return message;
}

export async function saveBotMessage(
  uid: string,
  chatId: string,
  result: ChatAnswerResult
): Promise<{ message: StoredMessage; chat: ChatSummary }> {
  const now = Date.now();
  const msgRef = chatMessagesCollection(uid, chatId).doc();
  const cRef = chatDocRef(uid, chatId);
  const db = getAdminDb();

  const aiQuestionSentiment = mapRouterSentiment(result.router.sentiment);

  const storedMessage: StoredMessage = {
    id: msgRef.id,
    sender: 'bot',
    text: result.answer,
    createdAt: now,
    found: result.found,
    sources: result.sources,
    stages: result.stages,
    usage: result.usage,
    intent: result.router.intent,
    questionType: result.router.questionType,
    sentiment: result.router.sentiment,
    ...(aiQuestionSentiment ? { aiQuestionSentiment } : {}),
  };

  let updatedChat: ChatSummary = {
    id: chatId,
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    lastMessagePreview: truncate(result.answer, 80),
    totals: addUsageToTotals(emptyTotals(), result.usage),
  };

  await db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(cRef);
    const data = chatSnap.data() ?? {};
    const prevTotals = parseTotals(data.totals);
    const nextTotals = addUsageToTotals(prevTotals, result.usage);

    tx.set(msgRef, {
      sender: 'bot',
      text: result.answer,
      createdAt: now,
      found: result.found,
      sources: result.sources,
      stages: result.stages,
      usage: result.usage,
      intent: result.router.intent,
      questionType: result.router.questionType,
      sentiment: result.router.sentiment,
      ...(aiQuestionSentiment ? { aiQuestionSentiment } : {}),
    });

    tx.set(
      cRef,
      {
        updatedAt: now,
        lastMessagePreview: truncate(result.answer, 80),
        totals: nextTotals,
      },
      { merge: true }
    );

    updatedChat = {
      id: chatId,
      title: typeof data.title === 'string' && data.title ? data.title : 'New chat',
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : now,
      updatedAt: now,
      lastMessagePreview: truncate(result.answer, 80),
      totals: nextTotals,
    };
  });

  return { message: storedMessage, chat: updatedChat };
}

export async function recordFailedCallUsage(
  uid: string,
  chatId: string,
  usage: TokenUsage
): Promise<ConversationTotals> {
  const cRef = chatDocRef(uid, chatId);
  const db = getAdminDb();

  return db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(cRef);
    const data = chatSnap.data() ?? {};
    const nextTotals = addUsageToTotals(parseTotals(data.totals), usage);
    tx.set(
      cRef,
      {
        updatedAt: Date.now(),
        totals: nextTotals,
      },
      { merge: true }
    );
    return nextTotals;
  });
}

// Privacy: stores ONLY structured skills, experience level/roles, and projects — never the file or full resume text.
export async function saveResumeProfileSummary(
  uid: string,
  profile: ResumeProfile
): Promise<void> {
  const db = getAdminDb();
  await db
    .collection('users')
    .doc(uid)
    .collection('resumeProfile')
    .doc('latest')
    .set({
      skills: profile.skills.map((s) => s.name),
      experienceLevel: profile.experience.level,
      experienceYears: profile.experience.years,
      projects: profile.projects.map((p) => ({
        name: p.name,
        summary: p.summary,
        skills: p.skills,
      })),
      updatedAt: Date.now(),
    });
}

export async function saveResumeUploadMessage(
  uid: string,
  chatId: string,
  attachment: StoredAttachment
): Promise<StoredMessage> {
  const now = Date.now();
  const msgRef = chatMessagesCollection(uid, chatId).doc();
  const cRef = chatDocRef(uid, chatId);
  const db = getAdminDb();

  const message: StoredMessage = {
    id: msgRef.id,
    sender: 'user',
    text: '',
    attachment,
    createdAt: now,
  };

  await db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(cRef);
    const currentTitle = chatSnap.data()?.title;
    const shouldSetTitle =
      typeof currentTitle !== 'string' ||
      currentTitle.trim().length === 0 ||
      currentTitle === 'New chat';

    tx.set(msgRef, {
      sender: 'user',
      text: '',
      attachment,
      createdAt: now,
    });

    tx.set(
      cRef,
      {
        ...(shouldSetTitle ? { title: truncate(`Resume: ${attachment.name}`, 48) } : {}),
        updatedAt: now,
        lastMessagePreview: truncate(`Resume: ${attachment.name}`, 80),
      },
      { merge: true }
    );
  });

  return message;
}

export async function saveJobRecommendationMessage(
  uid: string,
  chatId: string,
  payload: {
    text: string;
    resumeSummary?: ResumeSummary;
    jobRecommendations: RankedJobRecommendation[];
    upskilling: UpskillingRecommendation | null;
    stages: TokenUsage[];
    usage: TokenUsage;
    intent?: string;
  }
): Promise<{ message: StoredMessage; chat: ChatSummary }> {
  const now = Date.now();
  const msgRef = chatMessagesCollection(uid, chatId).doc();
  const cRef = chatDocRef(uid, chatId);
  const db = getAdminDb();
  const intent = payload.intent ?? 'resume_job_match';

  const storedMessage: StoredMessage = {
    id: msgRef.id,
    sender: 'bot',
    text: payload.text,
    createdAt: now,
    ...(payload.resumeSummary ? { resumeSummary: payload.resumeSummary } : {}),
    jobRecommendations: payload.jobRecommendations,
    ...(payload.upskilling ? { upskilling: payload.upskilling } : {}),
    stages: payload.stages,
    usage: payload.usage,
    intent,
    questionType: 'other',
    sentiment: 'neutral',
  };

  let updatedChat: ChatSummary = {
    id: chatId,
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    lastMessagePreview: truncate(payload.text, 80),
    totals: addUsageToTotals(emptyTotals(), payload.usage),
  };

  await db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(cRef);
    const data = chatSnap.data() ?? {};
    const prevTotals = parseTotals(data.totals);
    const nextTotals =
      payload.usage.totalTokens > 0
        ? addUsageToTotals(prevTotals, payload.usage)
        : prevTotals;

    tx.set(msgRef, {
      sender: 'bot',
      text: payload.text,
      createdAt: now,
      ...(payload.resumeSummary ? { resumeSummary: payload.resumeSummary } : {}),
      jobRecommendations: payload.jobRecommendations,
      ...(payload.upskilling ? { upskilling: payload.upskilling } : {}),
      stages: payload.stages,
      usage: payload.usage,
      intent,
      questionType: 'other',
      sentiment: 'neutral',
    });

    tx.set(
      cRef,
      {
        updatedAt: now,
        lastMessagePreview: truncate(payload.text, 80),
        totals: nextTotals,
      },
      { merge: true }
    );

    updatedChat = {
      id: chatId,
      title: typeof data.title === 'string' && data.title ? data.title : 'New chat',
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : now,
      updatedAt: now,
      lastMessagePreview: truncate(payload.text, 80),
      totals: nextTotals,
    };
  });

  return { message: storedMessage, chat: updatedChat };
}

export async function getSavedResumeProfile(
  uid: string
): Promise<SavedResumeProfileSummary | null> {
  const db = getAdminDb();
  const snap = await db
    .collection('users')
    .doc(uid)
    .collection('resumeProfile')
    .doc('latest')
    .get();

  if (!snap.exists) return null;
  const data = snap.data() ?? {};

  const skills = Array.isArray(data.skills)
    ? data.skills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];
  const rawLevel = data.experienceLevel;
  const experienceLevel: 'fresher' | 'early' | 'mid' | 'senior' =
    rawLevel === 'fresher' ||
    rawLevel === 'early' ||
    rawLevel === 'mid' ||
    rawLevel === 'senior'
      ? rawLevel
      : 'fresher';
  const experienceYears =
    typeof data.experienceYears === 'number' && Number.isFinite(data.experienceYears)
      ? data.experienceYears
      : 0;
  const projects = Array.isArray(data.projects)
    ? data.projects
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p) => ({
          name: typeof p.name === 'string' ? p.name : '',
          summary: typeof p.summary === 'string' ? p.summary : '',
          skills: Array.isArray(p.skills)
            ? p.skills.filter((sk): sk is string => typeof sk === 'string')
            : [],
        }))
        .filter((p) => p.name.length > 0)
    : [];

  return {
    skills,
    experienceLevel,
    experienceYears,
    projects,
  };
}

export async function getShownJobKeysInChat(
  uid: string,
  chatId: string
): Promise<Set<string>> {
  const keys = new Set<string>();
  const snap = await chatMessagesCollection(uid, chatId).get();
  for (const doc of snap.docs) {
    const data = doc.data();
    if (!Array.isArray(data.jobRecommendations)) continue;
    for (const job of data.jobRecommendations as RankedJobRecommendation[]) {
      if (job && typeof job.title === 'string') {
        keys.add(getJobDedupeKey(job));
      }
    }
  }
  return keys;
}

export async function updatePreviousBotReactionSentiment(
  uid: string,
  chatId: string,
  rawRouterSentiment: string,
  knownBotMessageId?: string | null
): Promise<void> {
  const mapped = mapRouterSentiment(rawRouterSentiment);
  if (!mapped) return;

  // Fast path: direct doc write when we already know the previous bot message ID from loadRecentHistoryWithLastBot
  if (knownBotMessageId) {
    await chatMessagesCollection(uid, chatId)
      .doc(knownBotMessageId)
      .set({ aiReactionSentiment: mapped }, { merge: true });
    return;
  }

  if (knownBotMessageId === null) {
    // Confirmed there was no prior bot message in this chat — skip redundant query
    return;
  }

  const snap = await chatMessagesCollection(uid, chatId)
    .orderBy('createdAt', 'desc')
    .limit(5)
    .get();

  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.sender === 'bot') {
      await doc.ref.set(
        {
          aiReactionSentiment: mapped,
        },
        { merge: true }
      );
      return;
    }
  }
}

export async function saveMessageFeedback(
  uid: string,
  chatId: string,
  messageId: string,
  feedback: FeedbackValue
): Promise<{ ok: boolean; humanFeedback: FeedbackValue; humanFeedbackAt: number } | null> {
  const msgRef = chatMessagesCollection(uid, chatId).doc(messageId);
  const snap = await msgRef.get();
  if (!snap.exists) return null;

  const data = snap.data();
  if (data?.sender !== 'bot') return null;

  const now = Date.now();
  await msgRef.set(
    {
      humanFeedback: feedback,
      humanFeedbackAt: now,
    },
    { merge: true }
  );

  return {
    ok: true,
    humanFeedback: feedback,
    humanFeedbackAt: now,
  };
}
