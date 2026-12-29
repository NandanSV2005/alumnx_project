import cors from 'cors';
import express, { type Request, type Response } from 'express';

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.post('/api/chat', (req: Request, res: Response) => {
  const rawMessage = req.body?.message;

  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    res.status(400).json({ error: 'Message must be a non-empty string.' });
    return;
  }

  const message = rawMessage.trim();
  res.json({ reply: `You said: ${message}` });
});

export default app;
