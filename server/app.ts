import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { answerFromKnowledgeBase, ChatServiceError } from './gemini.js';

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.post('/api/chat', async (req: Request, res: Response) => {
  const rawMessage = req.body?.message;

  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    res.status(400).json({ error: 'Message must be a non-empty string.' });
    return;
  }

  const message = rawMessage.trim();
  const history = req.body?.history;

  try {
    const result = await answerFromKnowledgeBase(message, history);
    res.json(result);
  } catch (err) {
    if (err instanceof ChatServiceError) {
      res.status(err.statusCode).json({
        error: err.message,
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
