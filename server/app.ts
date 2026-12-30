import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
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
  saveUserMessage,
} from './chatStore.js';
import {
  AuthError,
  verifyIdTokenFromRequest,
  type AuthenticatedUser,
} from './firebaseAdmin.js';
import { answerFromKnowledgeBase, ChatServiceError } from './gemini.js';

interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

const app = express();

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

export default app;
