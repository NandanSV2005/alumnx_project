# Alumnx AI Labs Assistant

A WhatsApp-style web chat application built with React, TypeScript, Vite, Tailwind CSS, and an Express API powered by Gemini (`@google/genai`) with two-stage retrieval (router + BM25 + grounded answer) over the Alumnx AI Labs Knowledge Base.

## Prerequisites

- Node.js 20+
- npm
- Organisers' Gemini key and base URL

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env` and set `GEMINI_FDE_TALENT_HUNT_KEY`, `GEMINI_BASE_URL`, and `GEMINI_MODEL` (plus optional pricing env vars). Never commit `.env`.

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
- `POST /api/chat` — accepts `{ "message": "...", "history": [...] }` (uses the last 8 messages), runs the `router` stage, retrieves the top 4 chunks from `server/knowledge.ts` via BM25, and runs the grounded `answer` stage returning `{ "answer", "found", "sources", "router", "stages", "usage" }`.

## Vercel Deployment

The Express app is exported from `api/index.ts` and routed via `vercel.json`. Add `GEMINI_FDE_TALENT_HUNT_KEY`, `GEMINI_BASE_URL`, `GEMINI_MODEL`, `GEMINI_INPUT_PRICE_PER_1M`, `GEMINI_OUTPUT_PRICE_PER_1M`, and `GEMINI_THINKING_PRICE_PER_1M` in your Vercel project's **Environment Variables** before deploying.
