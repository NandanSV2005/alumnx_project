import crypto from 'node:crypto';
import type { Request } from 'express';
import {
  mapRouterSentiment,
  type FeedbackValue,
  type SentimentSource,
} from './chatStore.js';
import { getAdminDb } from './firebaseAdmin.js';
import type { TokenUsage } from './gemini.js';
import type { RankedJobRecommendation } from './jobRanker.js';

const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

export type QuestionCategory =
  | 'Programs and courses'
  | 'Jobs'
  | 'Admission and cohorts'
  | 'Career guidance'
  | 'Others';

const ALL_CATEGORIES: QuestionCategory[] = [
  'Programs and courses',
  'Jobs',
  'Admission and cohorts',
  'Career guidance',
  'Others',
];

export class AdminError extends Error {
  statusCode: number;
  indexUrl?: string;

  constructor(statusCode: number, message: string, indexUrl?: string) {
    super(message);
    this.name = 'AdminError';
    this.statusCode = statusCode;
    this.indexUrl = indexUrl;
  }
}

function getConfiguredAdminPassword(): string {
  const pwd = process.env.ADMIN_PASSWORD?.trim();
  if (!pwd) {
    throw new AdminError(
      500,
      'ADMIN_PASSWORD is not configured on the server.'
    );
  }
  return pwd;
}

export function verifyAdminPassword(candidate: string): boolean {
  const expected = getConfiguredAdminPassword();
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
}

export function createAdminToken(): string {
  const secret = getConfiguredAdminPassword();
  const payload = JSON.stringify({
    role: 'admin',
    exp: Date.now() + TOKEN_TTL_MS,
  });
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyAdminTokenFromRequest(req: Request): void {
  const secret = getConfiguredAdminPassword();
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AdminError(401, 'Admin authentication required.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw new AdminError(401, 'Invalid admin token.');
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = signPayload(payloadB64, secret);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AdminError(401, 'Invalid admin token.');
  }

  let parsed: { role?: unknown; exp?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new AdminError(401, 'Invalid admin token.');
  }

  if (
    parsed.role !== 'admin' ||
    typeof parsed.exp !== 'number' ||
    parsed.exp < Date.now()
  ) {
    throw new AdminError(401, 'Admin session expired. Please sign in again.');
  }
}

function getClientIpKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp =
    typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : req.socket.remoteAddress ?? 'unknown';
  return crypto.createHash('sha256').update(rawIp).digest('hex').slice(0, 16);
}

export async function checkAdminLoginRateLimit(
  req: Request
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const db = getAdminDb();
  const ipKey = getClientIpKey(req);
  const docRef = db.collection('adminSecurity').doc(`login_${ipKey}`);
  const snap = await docRef.get();
  const data = snap.data() as { failures?: unknown } | undefined;
  const now = Date.now();
  const cutoff = now - LOGIN_WINDOW_MS;

  const recentFailures = Array.isArray(data?.failures)
    ? data.failures.filter((ts): ts is number => typeof ts === 'number' && ts > cutoff)
    : [];

  if (recentFailures.length >= LOGIN_MAX_ATTEMPTS) {
    const oldest = Math.min(...recentFailures);
    const retryAfterMs = Math.max(1000, oldest + LOGIN_WINDOW_MS - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordAdminLoginAttempt(
  req: Request,
  success: boolean
): Promise<void> {
  const db = getAdminDb();
  const ipKey = getClientIpKey(req);
  const docRef = db.collection('adminSecurity').doc(`login_${ipKey}`);

  if (success) {
    await docRef.delete().catch(() => {});
    return;
  }

  const now = Date.now();
  const cutoff = now - LOGIN_WINDOW_MS;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const data = snap.data() as { failures?: unknown } | undefined;
    const recent = Array.isArray(data?.failures)
      ? data.failures.filter((ts): ts is number => typeof ts === 'number' && ts > cutoff)
      : [];
    tx.set(docRef, {
      failures: [...recent, now],
      updatedAt: now,
    });
  });
}

export function maskSensitiveText(text: string): string {
  // Mask email addresses
  let masked = text.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[email masked]'
  );

  // Mask phone numbers (10-15 digits, keeping years like 2026-2027 intact)
  masked = masked.replace(
    /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){2,4}\d{2,5}/g,
    (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 15 ? '[phone masked]' : match;
    }
  );

  return masked;
}

export function classifyQuestionCategory(
  intent?: string,
  userQuestion?: string
): QuestionCategory {
  const combined = `${intent ?? ''} ${userQuestion ?? ''}`.toLowerCase();

  if (
    combined.includes('resume_job_match') ||
    /\b(job|jobs|hiring|placement|internship|referral|resume|apply|salary|lpa|talent[\s_-]?hunt)\b/i.test(
      combined
    )
  ) {
    return 'Jobs';
  }

  if (
    /\b(admission|cohort|batch|enroll|enrol|register|registration|apply|application|deadline|start[\s_-]?date|eligibility|seat|seats|join|how to join)\b/i.test(
      combined
    )
  ) {
    return 'Admission and cohorts';
  }

  if (
    /\b(career|roadmap|interview|role|roles|fde path|switch|fresher|freshers|portfolio|mistake|mistakes|working full time|guidance)\b/i.test(
      combined
    )
  ) {
    return 'Career guidance';
  }

  if (
    /\b(program|course|curriculum|fee|fees|price|cost|accelerator|mentorship|workshop|syllabus|week|module|schedule|timing|certificate|plan|plans|gst)\b/i.test(
      combined
    )
  ) {
    return 'Programs and courses';
  }

  return 'Others';
}

export function resolveEffectiveSentiment(msg: {
  humanFeedback?: FeedbackValue;
  aiReactionSentiment?: FeedbackValue;
  aiQuestionSentiment?: FeedbackValue;
  sentiment?: string;
}): { value: FeedbackValue | 'not_evaluated'; source: SentimentSource } {
  if (msg.humanFeedback) {
    return { value: msg.humanFeedback, source: 'Human provided' };
  }
  if (msg.aiReactionSentiment) {
    return { value: msg.aiReactionSentiment, source: 'AI evaluated' };
  }
  const qSent = msg.aiQuestionSentiment ?? mapRouterSentiment(msg.sentiment);
  if (qSent) {
    return { value: qSent, source: 'AI evaluated' };
  }
  return { value: 'not_evaluated', source: 'Not evaluated' };
}

const NON_QUESTION_TYPES = new Set([
  'complaint',
  'thanks',
  'small_talk',
  'greeting',
]);

const COMPLAINT_OR_SMALLTALK_TEXT_REGEX =
  /^(that'?s?\s+not\s+helpful|not\s+helpful|unhelpful|thanks|thank\s+you|thx|ty|hi|hello|hey|ok|okay|bye|goodbye|cool|great)[!.\s]*$/i;

export function isNonQuestionMessage(
  questionType?: string,
  intent?: string,
  text?: string
): boolean {
  const qt = (questionType ?? '').toLowerCase().trim();
  const it = (intent ?? '').toLowerCase().trim();
  if (NON_QUESTION_TYPES.has(qt) || NON_QUESTION_TYPES.has(it)) {
    return true;
  }
  if (text && COMPLAINT_OR_SMALLTALK_TEXT_REGEX.test(text.trim())) {
    return true;
  }
  return false;
}

function toDayString(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toISOString().slice(0, 10);
}

function anonymizeUid(uid: string): string {
  return `user_${crypto.createHash('sha256').update(uid).digest('hex').slice(0, 8)}`;
}

export interface AdminQueryItem {
  messageId: string;
  createdAt: number;
  question: string;
  category: QuestionCategory;
  found: boolean | null;
  sentiment: FeedbackValue | 'not_evaluated';
  sentimentSource: SentimentSource;
  stages: TokenUsage[];
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedCostUsd: number;
}

export interface AdminConversationRow {
  chatId: string;
  anonUser: string;
  title: string;
  updatedAt: number;
  queries: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedCostUsd: number;
  sentiment: FeedbackValue | 'not_evaluated';
  sentimentSource: SentimentSource;
  items: AdminQueryItem[];
}

export interface AdminDashboardData {
  summary: {
    conversations: number;
    queries: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  questionTypes: Array<{ category: QuestionCategory; count: number }>;
  sentiment: {
    human: { happy: number; neutral: number; not_happy: number };
    ai: { happy: number; neutral: number; not_happy: number };
    notEvaluated: number;
  };
  byStage: Array<{
    stage: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }>;
  byDay: Array<{
    date: string;
    queries: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }>;
  conversations: AdminConversationRow[];
  topMissingSkills: Array<{ skill: string; count: number }>;
  unansweredQuestions: Array<{
    chatId: string;
    anonUser: string;
    question: string;
    createdAt: number;
  }>;
}

export async function getAdminDashboardData(): Promise<AdminDashboardData> {
  const db = getAdminDb();

  const questionCounts = new Map<QuestionCategory, number>();
  for (const cat of ALL_CATEGORIES) questionCounts.set(cat, 0);

  const stageMap = new Map<
    string,
    {
      stage: string;
      calls: number;
      inputTokens: number;
      outputTokens: number;
      thinkingTokens: number;
      totalTokens: number;
      estimatedCostUsd: number;
    }
  >();

  const dayMap = new Map<
    string,
    {
      date: string;
      queries: number;
      inputTokens: number;
      outputTokens: number;
      thinkingTokens: number;
      totalTokens: number;
      estimatedCostUsd: number;
    }
  >();

  const missingSkillsMap = new Map<string, { label: string; count: number }>();
  const unansweredQuestions: AdminDashboardData['unansweredQuestions'] = [];
  const conversations: AdminConversationRow[] = [];

  const sentimentCounts = {
    human: { happy: 0, neutral: 0, not_happy: 0 },
    ai: { happy: 0, neutral: 0, not_happy: 0 },
    notEvaluated: 0,
  };

  let totalQueries = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalThinking = 0;
  let totalCost = 0;

  try {
    const userDocs = await db.collection('users').listDocuments();

    for (const userRef of userDocs) {
      const anonUser = anonymizeUid(userRef.id);
      const chatsSnap = await userRef.collection('chats').get();

      for (const chatDoc of chatsSnap.docs) {
        const chatData = chatDoc.data();
        const msgSnap = await chatDoc.ref
          .collection('messages')
          .orderBy('createdAt', 'asc')
          .get();

        const rawMessages = msgSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        })) as Array<Record<string, unknown>>;

        const items: AdminQueryItem[] = [];
        let convInput = 0;
        let convOutput = 0;
        let convThinking = 0;
        let convCost = 0;
        let lastUserQuestion = '';

        for (const m of rawMessages) {
          if (m.sender === 'user') {
            if (typeof m.text === 'string' && m.text.trim().length > 0) {
              lastUserQuestion = maskSensitiveText(m.text.trim());
            } else if (m.attachment && typeof m.attachment === 'object') {
              lastUserQuestion = '[Resume uploaded]';
            }
            continue;
          }

          if (m.sender !== 'bot') continue;

          totalQueries += 1;
          const createdAt =
            typeof m.createdAt === 'number' ? m.createdAt : Date.now();
          const intent = typeof m.intent === 'string' ? m.intent : undefined;
          const category = classifyQuestionCategory(intent, lastUserQuestion);
          questionCounts.set(category, (questionCounts.get(category) ?? 0) + 1);

          const resolved = resolveEffectiveSentiment({
            humanFeedback: m.humanFeedback as FeedbackValue | undefined,
            aiReactionSentiment: m.aiReactionSentiment as FeedbackValue | undefined,
            aiQuestionSentiment: m.aiQuestionSentiment as FeedbackValue | undefined,
            sentiment: typeof m.sentiment === 'string' ? m.sentiment : undefined,
          });

          if (resolved.source === 'Human provided' && resolved.value !== 'not_evaluated') {
            sentimentCounts.human[resolved.value] += 1;
          } else if (resolved.source === 'AI evaluated' && resolved.value !== 'not_evaluated') {
            sentimentCounts.ai[resolved.value] += 1;
          } else {
            sentimentCounts.notEvaluated += 1;
          }

          const stages = Array.isArray(m.stages) ? (m.stages as TokenUsage[]) : [];
          const usage =
            m.usage && typeof m.usage === 'object' ? (m.usage as TokenUsage) : null;

          const qIn = usage?.inputTokens ?? 0;
          const qOut = usage?.outputTokens ?? 0;
          const qThink = usage?.thinkingTokens ?? 0;
          const qCost = usage?.estimatedCostUsd ?? 0;

          convInput += qIn;
          convOutput += qOut;
          convThinking += qThink;
          convCost += qCost;

          totalInput += qIn;
          totalOutput += qOut;
          totalThinking += qThink;
          totalCost += qCost;

          // By stage
          const stagesToCount =
            stages.length > 0 ? stages : usage ? [usage] : [];
          for (const st of stagesToCount) {
            const key = st.stage || 'answer';
            const prev = stageMap.get(key) ?? {
              stage: key,
              calls: 0,
              inputTokens: 0,
              outputTokens: 0,
              thinkingTokens: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
            };
            prev.calls += 1;
            prev.inputTokens += st.inputTokens ?? 0;
            prev.outputTokens += st.outputTokens ?? 0;
            prev.thinkingTokens += st.thinkingTokens ?? 0;
            prev.totalTokens +=
              st.totalTokens ??
              (st.inputTokens ?? 0) + (st.outputTokens ?? 0) + (st.thinkingTokens ?? 0);
            prev.estimatedCostUsd = Number(
              (prev.estimatedCostUsd + (st.estimatedCostUsd ?? 0)).toFixed(6)
            );
            stageMap.set(key, prev);
          }

          // By day
          const dayKey = toDayString(createdAt);
          const dayPrev = dayMap.get(dayKey) ?? {
            date: dayKey,
            queries: 0,
            inputTokens: 0,
            outputTokens: 0,
            thinkingTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
          };
          dayPrev.queries += 1;
          dayPrev.inputTokens += qIn;
          dayPrev.outputTokens += qOut;
          dayPrev.thinkingTokens += qThink;
          dayPrev.totalTokens += qIn + qOut + qThink;
          dayPrev.estimatedCostUsd = Number((dayPrev.estimatedCostUsd + qCost).toFixed(6));
          dayMap.set(dayKey, dayPrev);

          // Unanswered questions (exclude complaints, thanks, and small talk)
          const foundVal = typeof m.found === 'boolean' ? m.found : null;
          const msgQuestionType =
            typeof m.questionType === 'string' ? m.questionType : undefined;
          if (
            foundVal === false &&
            lastUserQuestion &&
            lastUserQuestion !== '[Resume uploaded]' &&
            !isNonQuestionMessage(msgQuestionType, intent, lastUserQuestion)
          ) {
            unansweredQuestions.push({
              chatId: chatDoc.id,
              anonUser,
              question: lastUserQuestion,
              createdAt,
            });
          }

          // Missing skills from saved job recommendations
          if (Array.isArray(m.jobRecommendations)) {
            for (const job of m.jobRecommendations as RankedJobRecommendation[]) {
              if (!Array.isArray(job.missingSkills)) continue;
              for (const sk of job.missingSkills) {
                const trimmed = String(sk).trim();
                if (!trimmed) continue;
                const norm = trimmed.toLowerCase();
                const entry = missingSkillsMap.get(norm);
                if (entry) {
                  entry.count += 1;
                } else {
                  missingSkillsMap.set(norm, { label: trimmed, count: 1 });
                }
              }
            }
          }

          items.push({
            messageId: String(m.id),
            createdAt,
            question: lastUserQuestion || '(no question text)',
            category,
            found: foundVal,
            sentiment: resolved.value,
            sentimentSource: resolved.source,
            stages: stagesToCount,
            inputTokens: qIn,
            outputTokens: qOut,
            thinkingTokens: qThink,
            estimatedCostUsd: Number(qCost.toFixed(6)),
          });
        }

        // Determine conversation-level sentiment: latest human-evaluated reply if any, else latest evaluated reply
        const humanItems = items.filter((i) => i.sentimentSource === 'Human provided');
        const evalItems = items.filter((i) => i.sentiment !== 'not_evaluated');
        const convRep =
          humanItems.length > 0
            ? humanItems[humanItems.length - 1]
            : evalItems.length > 0
              ? evalItems[evalItems.length - 1]
              : null;

        const rawTitle =
          typeof chatData.title === 'string' && chatData.title
            ? maskSensitiveText(chatData.title)
            : 'Untitled chat';

        conversations.push({
          chatId: chatDoc.id,
          anonUser,
          title: rawTitle.startsWith('Resume:') ? 'Resume job search' : rawTitle,
          updatedAt:
            typeof chatData.updatedAt === 'number' ? chatData.updatedAt : Date.now(),
          queries: items.length,
          inputTokens: convInput,
          outputTokens: convOutput,
          thinkingTokens: convThinking,
          estimatedCostUsd: Number(convCost.toFixed(6)),
          sentiment: convRep ? convRep.sentiment : 'not_evaluated',
          sentimentSource: convRep ? convRep.sentimentSource : 'Not evaluated',
          items,
        });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const urlMatch = message.match(/https:\/\/console\.firebase\.google\.com[^\s"']+/i);
    if (urlMatch) {
      throw new AdminError(
        500,
        'Firestore requires an index for this query. Open the link below to create it.',
        urlMatch[0]
      );
    }
    throw new AdminError(500, 'Failed to load admin analytics from Firestore.');
  }

  conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  unansweredQuestions.sort((a, b) => b.createdAt - a.createdAt);

  const topMissingSkills = Array.from(missingSkillsMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)
    .map((entry) => ({ skill: entry.label, count: entry.count }));

  const byDay = Array.from(dayMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  const byStage = Array.from(stageMap.values()).sort(
    (a, b) => b.totalTokens - a.totalTokens
  );

  return {
    summary: {
      conversations: conversations.length,
      queries: totalQueries,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      thinkingTokens: totalThinking,
      totalTokens: totalInput + totalOutput + totalThinking,
      estimatedCostUsd: Number(totalCost.toFixed(6)),
    },
    questionTypes: ALL_CATEGORIES.map((category) => ({
      category,
      count: questionCounts.get(category) ?? 0,
    })),
    sentiment: sentimentCounts,
    byStage,
    byDay,
    conversations,
    topMissingSkills,
    unansweredQuestions: unansweredQuestions.slice(0, 30),
  };
}
