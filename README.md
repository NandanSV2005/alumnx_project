# Alumnx AI Labs Assistant

A WhatsApp-style web chat application built with React, TypeScript, Vite, Tailwind CSS, and an Express API configured for Vercel deployment.

## Prerequisites

- Node.js 20+
- npm

## Setup

```bash
npm install
```

Optionally copy `.env.example` to `.env` if you want to customize the local API port:

```bash
cp .env.example .env
```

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
- `POST /api/chat` — accepts `{ "message": "..." }` and returns `{ "reply": "You said: ..." }`

## Vercel Deployment

The Express app is exported from `api/index.ts` and routed via `vercel.json`. Deploy directly with Vercel CLI (`vercel`) or by connecting the repository in the Vercel dashboard.
