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
  getUserChatWithMessages,
  listUserChats,
  loadRecentHistory,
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
import { rankJobsForResume } from './jobRanker.js';
import { searchJobsViaMcp } from './mcpJobs.js';
import {
  extractResumeProfile,
  extractTextFromResume,
  scrubPii,
} from './resume.js';

interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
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
  try {
    req.user = await verifyIdTokenFromRequest(req);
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
    // Enforce per-user 10 messages / minute rate limit in Firestore
    const rateLimit = await checkAndConsumeRateLimit(uid);
    if (!rateLimit.allowed) {
      res.status(429).json({
        error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
      });
      return;
    }

    let chatId: string;
    if (requestedChatId) {
      const exists = await ensureUserChatExists(uid, requestedChatId);
      if (!exists) {
        res.status(404).json({ error: 'Chat not found.' });
        return;
      }
      chatId = requestedChatId;
    } else {
      const created = await createUserChat(uid);
      chatId = created.id;
    }
    activeChatId = chatId;

    // Load last 8 messages strictly from Firestore (never trust browser history)
    const serverHistory = await loadRecentHistory(uid, chatId, 8);

    // Save the user message
    const userMessage = await saveUserMessage(uid, chatId, message);

    // Run router + BM25 + grounded answer
    const result = await answerFromKnowledgeBase(message, serverHistory);

    // Record user's reaction sentiment from the router call on the previous bot reply (no extra Gemini call)
    await updatePreviousBotReactionSentiment(uid, chatId, result.router.sentiment);

    // Save the bot message and update persisted chat totals
    const { message: botMessage, chat } = await saveBotMessage(
      uid,
      chatId,
      result
    );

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
      const rateLimit = await checkAndConsumeRateLimit(uid);
      if (!rateLimit.allowed) {
        res.status(429).json({
          error: `Rate limit reached (10 messages per minute). Please wait ${rateLimit.retryAfterSeconds}s and try again.`,
        });
        return;
      }

      let chatId: string;
      if (requestedChatId) {
        const exists = await ensureUserChatExists(uid, requestedChatId);
        if (!exists) {
          res.status(404).json({ error: 'Chat not found.' });
          return;
        }
        chatId = requestedChatId;
      } else {
        const created = await createUserChat(uid);
        chatId = created.id;
      }
      activeChatId = chatId;

      // 1. Read text from PDF (unpdf) or DOCX (mammoth)
      const rawText = await extractTextFromResume(file.buffer, file.originalname);

      // 2. Scrub PII (email, phone, address) BEFORE sending to Gemini or MCP
      const scrubbedText = scrubPii(rawText);

      // 3. Extract structured skills, experience, and projects via Gemini
      const { profile, usage: extractUsage } = await extractResumeProfile(scrubbedText);
      recordedStages.push(extractUsage);

      // 4. Save ONLY skills, experience level, and projects (never file or full text)
      await saveResumeProfileSummary(uid, profile);

      // 5. Save user attachment bubble in chat history
      const userMessage = await saveResumeUploadMessage(uid, chatId, {
        name: file.originalname,
        size: file.size,
        extension,
      });

      // 6. Query Alumnx MCP search_jobs_by_resume for ~15 jobs (allowlist only, never post_job)
      const mcpJobs = await searchJobsViaMcp(scrubbedText, 15);

      // 7. Filter by experience, score matching skills, verify proof lines, pick best 5
      const { recommendations, upskilling } = rankJobsForResume(
        mcpJobs,
        profile,
        scrubbedText,
        5
      );

      const resumeSummary: ResumeSummary = {
        skillsCount: profile.skills.length,
        experienceLevel: profile.experience.level,
        experienceYears: profile.experience.years,
        projectsCount: profile.projects.length,
        topSkills: profile.skills.slice(0, 8).map((s) => s.name),
      };

      const totalUsage = combineStageUsages(recordedStages, extractUsage.model);
      const bestScore = recommendations.length > 0 ? recommendations[0].score : 0;
      const summaryText =
        recommendations.length > 0 && bestScore >= 50
          ? `Found ${recommendations.length} top matching job${recommendations.length === 1 ? '' : 's'} from Alumnx based on your resume (${profile.skills.length} verified skills, ${profile.experience.level} level).`
          : 'No strong match found for your resume.';

      // 8. Save job cards message & update persisted chat totals
      const { message: botMessage, chat } = await saveJobRecommendationMessage(
        uid,
        chatId,
        {
          text: summaryText,
          resumeSummary,
          jobRecommendations: recommendations,
          upskilling,
          stages: recordedStages,
          usage: totalUsage,
        }
      );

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
