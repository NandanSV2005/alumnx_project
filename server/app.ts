import { performance } from 'node:perf_hooks';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  AdminError,
  checkAdminLoginRateLimit,
  createAdminToken,
  getAdminDashboardData,
  recordAdminLoginAttempt,
  verifyAdminPassword,
  verifyAdminTokenFromRequest,
} from './admin.js';
import {
  checkAndConsumeRateLimit,
  createUserChat,
  deleteUserChat,
  ensureUserChatExists,
  getSavedResumeProfile,
  getShownJobKeysInChat,
  getUserChatWithMessages,
  listUserChats,
  loadRecentHistoryWithLastBot,
  recordFailedCallUsage,
  saveBotMessage,
  saveJobRecommendationMessage,
  saveMessageFeedback,
  saveResumeProfileSummary,
  saveResumeUploadMessage,
  saveUserMessage,
  updatePreviousBotReactionSentiment,
  type FeedbackValue,
  type ResumeSummary,
} from './chatStore.js';
import {
  AuthError,
  verifyIdTokenFromRequest,
  type AuthenticatedUser,
} from './firebaseAdmin.js';
import {
  answerFromKnowledgeBase,
  ChatServiceError,
  combineStageUsages,
  type TokenUsage,
} from './gemini.js';
import {
  getKeywordsForRole,
  rankJobsForResume,
  refineJobsByPreferences,
  type LocationChoice,
  type RoleChoice,
  type WorkModeChoice,
} from './jobRanker.js';
import {
  searchJobsByKeywordViaMcp,
  searchJobsViaMcp,
} from './mcpJobs.js';
import {
  extractResumeProfile,
  extractTextFromResume,
  scrubPii,
} from './resume.js';

interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  authMs?: number;
}

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 4 * 1024 * 1024, // 4 MB
  },
});

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authStart = performance.now();
  try {
    req.user = await verifyIdTokenFromRequest(req);
    req.authMs = Math.round(performance.now() - authStart);
    next();
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(401).json({ error: 'Authentication required.' });
  }
}

app.get('/api/chats', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const chats = await listUserChats(req.user!.uid);
    res.json({ chats });
  } catch {
    res.status(500).json({ error: 'Failed to load chats.' });
  }
});

app.post('/api/chats', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawTitle = req.body?.title;
    const title =
      typeof rawTitle === 'string' && rawTitle.trim().length > 0
        ? rawTitle.trim().slice(0, 80)
        : 'New chat';
    const chat = await createUserChat(req.user!.uid, title);
    res.status(201).json({ chat });
  } catch {
    res.status(500).json({ error: 'Failed to create chat.' });
  }
});

app.get(
  '/api/chats/:chatId',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const chatId = String(req.params.chatId ?? '').trim();
    if (!chatId) {
      res.status(400).json({ error: 'Chat ID is required.' });
      return;
    }

    try {
      const result = await getUserChatWithMessages(req.user!.uid, chatId);
      if (!result) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to load chat messages.' });
    }
  }
);

app.delete(
  '/api/chats/:chatId',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const chatId = String(req.params.chatId ?? '').trim();
    if (!chatId) {
      res.status(400).json({ error: 'Chat ID is required.' });
      return;
    }

    try {
      const deleted = await deleteUserChat(req.user!.uid, chatId);
      if (!deleted) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete chat.' });
    }
  }
);

app.post('/api/chat', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const reqStart = performance.now();
  const rawMessage = req.body?.message;
  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    res.status(400).json({ error: 'Message must be a non-empty string.' });
    return;
  }

  const uid = req.user!.uid;
  const message = rawMessage.trim();
  const requestedChatId =
    typeof req.body?.chatId === 'string' && req.body.chatId.trim().length > 0
      ? req.body.chatId.trim()
      : null;

  let activeChatId: string | null = null;

  try {
    // Run independent Firestore reads (rate limit, chat existence, last 8 messages) in parallel
    const histStart = performance.now();
    let chatId: string;
    let serverHistory: Awaited<ReturnType<typeof loadRecentHistoryWithLastBot>>['history'];
    let lastBotMessageId: string | null;

    if (requestedChatId) {
      const [rateLimit, exists, historyData] = await Promise.all([
        checkAndConsumeRateLimit(uid),
        ensureUserChatExists(uid, requestedChatId),
        loadRecentHistoryWithLastBot(uid, requestedChatId, 8),
      ]);

      if (!rateLimit.allowed) {
        res.status(429).json({
          error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
        });
        return;
      }
      if (!exists) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }

      chatId = requestedChatId;
      serverHistory = historyData.history;
      lastBotMessageId = historyData.lastBotMessageId;
    } else {
      const rateLimit = await checkAndConsumeRateLimit(uid);
      if (!rateLimit.allowed) {
        res.status(429).json({
          error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
        });
        return;
      }
      const created = await createUserChat(uid);
      chatId = created.id;
      serverHistory = [];
      lastBotMessageId = null;
    }
    const historyMs = Math.round(performance.now() - histStart);
    activeChatId = chatId;

    // Save the user message in parallel with Gemini router + BM25 + answer (history was already loaded)
    const [userMessage, result] = await Promise.all([
      saveUserMessage(uid, chatId, message),
      answerFromKnowledgeBase(message, serverHistory),
    ]);

    // Update previous bot reaction sentiment & save new bot message in parallel before replying
    const saveStart = performance.now();
    const [, { message: botMessage, chat }] = await Promise.all([
      updatePreviousBotReactionSentiment(
        uid,
        chatId,
        result.router.sentiment,
        lastBotMessageId
      ),
      saveBotMessage(uid, chatId, result),
    ]);
    const saveMs = Math.round(performance.now() - saveStart);
    const totalMs = Math.round(performance.now() - reqStart) + (req.authMs ?? 0);

    // Structured timing log (no message text or secrets)
    console.log('[TIMING]', {
      route: '/api/chat',
      authMs: req.authMs ?? 0,
      historyMs,
      routerMs: result.timings?.routerMs ?? 0,
      searchMs: result.timings?.searchMs ?? 0,
      answerMs: result.timings?.answerMs ?? 0,
      mcpMs: 0,
      saveMs,
      totalMs,
    });

    res.json({
      chatId,
      chat,
      userMessage,
      botMessage,
      ...result,
    });
  } catch (err) {
    if (err instanceof ChatServiceError) {
      let totals;
      if (err.usage && activeChatId) {
        try {
          totals = await recordFailedCallUsage(uid, activeChatId, err.usage);
        } catch {
          // Best effort recording
        }
      }

      res.status(err.statusCode).json({
        error: err.message,
        ...(activeChatId ? { chatId: activeChatId } : {}),
        ...(totals ? { totals } : {}),
        ...(err.usage ? { usage: err.usage } : {}),
        ...(err.stages ? { stages: err.stages } : {}),
      });
      return;
    }

    res.status(500).json({
      error: 'An unexpected error occurred while processing your message.',
    });
  }
});

function handleResumeUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({ error: 'File is too large. Maximum allowed size is 4 MB.' });
      return;
    }
    res.status(400).json({ error: 'Failed to process uploaded file.' });
  });
}

app.post(
  '/api/resume',
  requireAuth,
  handleResumeUploadMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    const reqStart = performance.now();
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please upload a .pdf or .docx resume file.' });
      return;
    }

    const lowerName = file.originalname.toLowerCase();
    const extension: '.pdf' | '.docx' | null = lowerName.endsWith('.pdf')
      ? '.pdf'
      : lowerName.endsWith('.docx')
        ? '.docx'
        : null;

    if (!extension) {
      res.status(400).json({ error: 'Only .pdf and .docx files are allowed.' });
      return;
    }

    const uid = req.user!.uid;
    const requestedChatId =
      typeof req.body?.chatId === 'string' && req.body.chatId.trim().length > 0
        ? req.body.chatId.trim()
        : null;

    let activeChatId: string | null = null;
    const recordedStages: TokenUsage[] = [];

    try {
      // Run rate limit, chat check, and PDF/DOCX text extraction in parallel
      const prepStart = performance.now();
      const [rateLimit, chatExists, rawText] = await Promise.all([
        checkAndConsumeRateLimit(uid),
        requestedChatId ? ensureUserChatExists(uid, requestedChatId) : Promise.resolve(true),
        extractTextFromResume(file.buffer, file.originalname),
      ]);
      const historyMs = Math.round(performance.now() - prepStart);

      if (!rateLimit.allowed) {
        res.status(429).json({
          error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
        });
        return;
      }

      if (requestedChatId && !chatExists) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }

      let chatId: string;
      if (requestedChatId) {
        chatId = requestedChatId;
      } else {
        const created = await createUserChat(uid);
        chatId = created.id;
      }
      activeChatId = chatId;

      // Scrub PII (email, phone, address) BEFORE sending to Gemini or MCP
      const scrubbedText = scrubPii(rawText);

      // Run Gemini resume extraction, MCP job search, and user attachment save in parallel
      let extractMs = 0;
      let mcpMs = 0;

      const extractPromise = (async () => {
        const t0 = performance.now();
        const resExtract = await extractResumeProfile(scrubbedText);
        extractMs = Math.round(performance.now() - t0);
        return resExtract;
      })();

      const mcpPromise = (async () => {
        const t0 = performance.now();
        const resJobs = await searchJobsViaMcp(scrubbedText, 15);
        mcpMs = Math.round(performance.now() - t0);
        return resJobs;
      })();

      const [{ profile, usage: extractUsage }, mcpJobs, userMessage] =
        await Promise.all([
          extractPromise,
          mcpPromise,
          saveResumeUploadMessage(uid, chatId, {
            name: file.originalname,
            size: file.size,
            extension,
          }),
        ]);
      recordedStages.push(extractUsage);

      // Filter by experience, score matching skills, verify proof lines, pick best 5
      const rankStart = performance.now();
      const { recommendations, upskilling } = rankJobsForResume(
        mcpJobs,
        profile,
        scrubbedText,
        5
      );
      const searchMs = Math.round(performance.now() - rankStart);

      const resumeSummary: ResumeSummary = {
        skillsCount: profile.skills.length,
        experienceLevel: profile.experience.level,
        experienceYears: profile.experience.years,
        projectsCount: profile.projects.length,
        topSkills: profile.skills.slice(0, 8).map((s) => s.name),
      };

      const totalUsage = combineStageUsages(recordedStages, extractUsage.model);
      const bestScore = recommendations.length > 0 ? (recommendations[0].score ?? 0) : 0;
      const summaryText =
        recommendations.length > 0 && bestScore >= 50
          ? `Found ${recommendations.length} top matching job${recommendations.length === 1 ? '' : 's'} from Alumnx based on your resume (${profile.skills.length} verified skills, ${profile.experience.level} level).`
          : 'No strong match found for your resume.';

      // Save structured resume profile summary + job cards message in parallel before replying
      const saveStart = performance.now();
      const [, { message: botMessage, chat }] = await Promise.all([
        saveResumeProfileSummary(uid, profile),
        saveJobRecommendationMessage(uid, chatId, {
          text: summaryText,
          resumeSummary,
          jobRecommendations: recommendations,
          upskilling,
          stages: recordedStages,
          usage: totalUsage,
        }),
      ]);
      const saveMs = Math.round(performance.now() - saveStart);
      const totalMs = Math.round(performance.now() - reqStart) + (req.authMs ?? 0);

      console.log('[TIMING]', {
        route: '/api/resume',
        authMs: req.authMs ?? 0,
        historyMs,
        routerMs: 0,
        searchMs,
        answerMs: extractMs,
        mcpMs,
        saveMs,
        totalMs,
      });

      res.json({
        chatId,
        chat,
        userMessage,
        botMessage,
        resumeSummary,
        jobRecommendations: recommendations,
        upskilling,
        stages: recordedStages,
        usage: totalUsage,
      });
    } catch (err) {
      const stagesToReport =
        err instanceof ChatServiceError && err.stages?.length
          ? err.stages
          : recordedStages;
      const usageToReport =
        err instanceof ChatServiceError && err.usage
          ? err.usage
          : stagesToReport.length > 0
            ? combineStageUsages(stagesToReport, stagesToReport[0].model)
            : undefined;

      let totals;
      if (usageToReport && activeChatId) {
        try {
          totals = await recordFailedCallUsage(uid, activeChatId, usageToReport);
        } catch {
          // Best effort
        }
      }

      if (err instanceof ChatServiceError) {
        res.status(err.statusCode).json({
          error: err.message,
          ...(activeChatId ? { chatId: activeChatId } : {}),
          ...(totals ? { totals } : {}),
          ...(usageToReport ? { usage: usageToReport } : {}),
          ...(stagesToReport.length > 0 ? { stages: stagesToReport } : {}),
        });
        return;
      }

      res.status(500).json({
        error: 'An unexpected error occurred while analysing your resume.',
        ...(activeChatId ? { chatId: activeChatId } : {}),
        ...(totals ? { totals } : {}),
        ...(usageToReport ? { usage: usageToReport } : {}),
      });
    }
  }
);

app.post(
  '/api/jobs/refine',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const reqStart = performance.now();
    const uid = req.user!.uid;

    const validRoles: RoleChoice[] = [
      'AI/ML',
      'Web development',
      'Data',
      'Software / Backend',
      'Forward Deployed Engineer',
      'DevOps / Cloud',
      'Other',
    ];
    const validLocations: LocationChoice[] = [
      'Bengaluru',
      'Hyderabad',
      'Pune',
      'Chennai',
      'Delhi NCR',
      'Mumbai',
      'Anywhere in India',
      'Outside India',
    ];
    const validModes: WorkModeChoice[] = ['Remote', 'Hybrid', 'Office', 'Any'];

    const role = req.body?.role as RoleChoice;
    const customRole =
      typeof req.body?.customRole === 'string' ? req.body.customRole.trim() : '';
    const location = req.body?.location as LocationChoice;
    const workMode = req.body?.workMode as WorkModeChoice;
    const requestedChatId =
      typeof req.body?.chatId === 'string' && req.body.chatId.trim().length > 0
        ? req.body.chatId.trim()
        : null;

    if (!validRoles.includes(role)) {
      res.status(400).json({ error: 'Please choose a valid role.' });
      return;
    }
    if (role === 'Other' && !customRole) {
      res.status(400).json({ error: 'Please enter a short role name for Other.' });
      return;
    }
    if (!validLocations.includes(location)) {
      res.status(400).json({ error: 'Please choose a valid location.' });
      return;
    }
    if (!validModes.includes(workMode)) {
      res.status(400).json({ error: 'Please choose a valid work mode.' });
      return;
    }

    try {
      // Load rate limit, chat check, saved resume profile, and already-shown jobs in parallel
      const histStart = performance.now();
      const [rateLimit, chatExists, savedProfile, shownKeys] = await Promise.all([
        checkAndConsumeRateLimit(uid),
        requestedChatId ? ensureUserChatExists(uid, requestedChatId) : Promise.resolve(true),
        getSavedResumeProfile(uid),
        requestedChatId
          ? getShownJobKeysInChat(uid, requestedChatId)
          : Promise.resolve(new Set<string>()),
      ]);
      const historyMs = Math.round(performance.now() - histStart);

      if (!rateLimit.allowed) {
        res.status(429).json({
          error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
        });
        return;
      }
      if (requestedChatId && !chatExists) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }
      if (!savedProfile) {
        res.status(400).json({
          error: 'No saved resume profile found. Please upload your resume first.',
        });
        return;
      }

      let chatId: string;
      if (requestedChatId) {
        chatId = requestedChatId;
      } else {
        const created = await createUserChat(uid);
        chatId = created.id;
      }

      const roleLabel = role === 'Other' ? customRole : role;
      const userSummaryText = `Looking for: ${roleLabel} · ${location} · ${workMode}`;

      // Zero Gemini calls: query MCP search_jobs_by_keyword + search_jobs_by_resume using saved profile in parallel
      const keywords = getKeywordsForRole(role, customRole);
      const profileResumeText = [
        `Experience: ${savedProfile.experienceYears} years (${savedProfile.experienceLevel})`,
        savedProfile.skills.length > 0 ? `Skills: ${savedProfile.skills.join(', ')}` : '',
        savedProfile.projects.length > 0
          ? `Projects: ${savedProfile.projects.map((p) => `${p.name} ${p.summary}`).join('; ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const mcpStart = performance.now();
      const [userMessage, resumeJobs, ...keywordJobLists] = await Promise.all([
        saveUserMessage(uid, chatId, userSummaryText),
        profileResumeText
          ? searchJobsViaMcp(profileResumeText, 15).catch(() => [])
          : Promise.resolve([]),
        ...keywords.map((kw) => searchJobsByKeywordViaMcp(kw, 15)),
      ]);
      const mcpMs = Math.round(performance.now() - mcpStart);

      const combinedJobs = [...keywordJobLists.flat(), ...resumeJobs];

      const searchStart = performance.now();
      const recommendations = refineJobsByPreferences(
        combinedJobs,
        savedProfile,
        { role, customRole, location, workMode },
        shownKeys,
        5
      );
      const searchMs = Math.round(performance.now() - searchStart);

      const noMatches = recommendations.length === 0;
      const botText = noMatches
        ? `No matching jobs found for ${roleLabel} in ${location} (${workMode}) that fit your experience and haven't already been shown. You can change an answer below to try different preferences.`
        : `Found ${recommendations.length} new job${recommendations.length === 1 ? '' : 's'} matching ${roleLabel} · ${location} · ${workMode}:`;

      const zeroUsage: TokenUsage = {
        stage: 'total',
        model: process.env.GEMINI_MODEL?.trim() || 'none',
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };

      const saveStart = performance.now();
      const { message: botMessage, chat } = await saveJobRecommendationMessage(
        uid,
        chatId,
        {
          text: botText,
          jobRecommendations: recommendations,
          upskilling: null,
          stages: [],
          usage: zeroUsage,
          intent: 'job_refine',
        }
      );
      const saveMs = Math.round(performance.now() - saveStart);
      const totalMs = Math.round(performance.now() - reqStart) + (req.authMs ?? 0);

      console.log('[TIMING]', {
        route: '/api/jobs/refine',
        authMs: req.authMs ?? 0,
        historyMs,
        routerMs: 0,
        searchMs,
        answerMs: 0,
        mcpMs,
        saveMs,
        totalMs,
      });

      res.json({
        chatId,
        chat,
        userMessage,
        botMessage,
        jobRecommendations: recommendations,
        noMatches,
      });
    } catch (err) {
      if (err instanceof ChatServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error: 'Failed to refine job recommendations. Please try again.',
      });
    }
  }
);

app.post(
  '/api/chats/:chatId/messages/:messageId/feedback',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const chatId = String(req.params.chatId ?? '').trim();
    const messageId = String(req.params.messageId ?? '').trim();
    const rawFeedback = req.body?.feedback;

    if (
      rawFeedback !== 'happy' &&
      rawFeedback !== 'neutral' &&
      rawFeedback !== 'not_happy'
    ) {
      res
        .status(400)
        .json({ error: 'Feedback must be one of: happy, neutral, not_happy.' });
      return;
    }

    try {
      const saved = await saveMessageFeedback(
        req.user!.uid,
        chatId,
        messageId,
        rawFeedback as FeedbackValue
      );
      if (!saved) {
        res.status(404).json({ error: 'Bot message not found.' });
        return;
      }
      res.json(saved);
    } catch {
      res.status(500).json({ error: 'Failed to save feedback.' });
    }
  }
);

app.post('/api/admin/login', async (req: Request, res: Response) => {
  try {
    const rate = await checkAdminLoginRateLimit(req);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many failed login attempts. Please wait ${rate.retryAfterSeconds}s and try again.`,
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || !verifyAdminPassword(password)) {
      await recordAdminLoginAttempt(req, false);
      res.status(401).json({ error: 'Invalid admin password.' });
      return;
    }

    await recordAdminLoginAttempt(req, true);
    const token = createAdminToken();
    res.json({ token });
  } catch (err) {
    if (err instanceof AdminError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Failed to sign in to admin dashboard.' });
  }
});

app.get('/api/admin/dashboard', async (req: Request, res: Response) => {
  try {
    verifyAdminTokenFromRequest(req);
    const data = await getAdminDashboardData();
    res.json(data);
  } catch (err) {
    if (err instanceof AdminError) {
      res.status(err.statusCode).json({
        error: err.message,
        ...(err.indexUrl ? { indexUrl: err.indexUrl } : {}),
      });
      return;
    }
    res.status(500).json({ error: 'Failed to load admin dashboard.' });
  }
});

export default app;
