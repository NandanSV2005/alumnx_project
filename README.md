# Alumnx AI Labs Assistant

A WhatsApp-style web chat application built with React, TypeScript, Vite, Tailwind CSS, and an Express API powered by Gemini (`@google/genai`) grounded in the Alumnx AI Labs Knowledge Base.

## Prerequisites

- Node.js 20+
- npm
- A Google Gemini API key

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env` and set your `GEMINI_API_KEY` (and optionally `GEMINI_MODEL` and token pricing env vars). Never commit `.env`.

## Run Locally

Start both the Express API (`http://localhost:3010`) and Vite frontend (`http://localhost:5180`):

```bash
npm run dev
```

You can also run them separately:

```bash
npm run dev:server
npm run dev:client
```

## Build

Type-check and build the production bundle:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

## API Endpoints

- `GET /api/health` — returns `{ "ok": true }`
- `POST /api/chat` — accepts `{ "message": "...", "history": [...] }` (sends up to the last 8 messages as history) and returns `{ "answer", "found", "sources", "usage" }` grounded in `server/knowledge.ts`.

## Vercel Deployment

The Express app is exported from `api/index.ts` and routed via `vercel.json`. Add `GEMINI_API_KEY` (and optionally `GEMINI_MODEL=gemini-3.5-flash-lite`, `GEMINI_INPUT_PRICE_PER_1M`, `GEMINI_OUTPUT_PRICE_PER_1M`, `GEMINI_THINKING_PRICE_PER_1M`) in your Vercel project's **Environment Variables** before deploying.
