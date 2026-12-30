# Alumnx AI Labs Assistant

A WhatsApp-style web chat application built with React, TypeScript, Vite, Tailwind CSS, Express, Firebase Auth (Google Sign-In), Firestore (server-side only), and Gemini (`@google/genai`) with two-stage retrieval (router + BM25 + grounded answer) over the Alumnx AI Labs Knowledge Base.

## Prerequisites

- Node.js 20+
- npm
- Organisers' Gemini key and base URL
- Firebase project with Google Sign-In enabled and Firestore database created

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env` with your Gemini and Firebase (`VITE_FIREBASE_*` + `FIREBASE_*`) variables. Never commit `.env` or any Firebase service account JSON file.

## Run Locally

Start both the Express API (`http://localhost:3010`) and Vite frontend (`http://localhost:5180`):

```bash
npm run dev
```

## Build

Type-check and build the production bundle:

```bash
npm run build
```

## API Endpoints

- `GET /api/health` — public health check returning `{ "ok": true }`
- `GET /api/chats` — list signed-in user's chats (requires `Authorization: Bearer <Firebase ID token>`)
- `POST /api/chats` — create a new chat for the signed-in user
- `GET /api/chats/:chatId` — load a chat and its saved messages
- `DELETE /api/chats/:chatId` — delete a chat and its messages
- `POST /api/chat` — accepts `{ "chatId"?, "message" }`, enforces 10 messages/minute in Firestore, loads the last 8 messages from Firestore, runs `router` → BM25 top 4 chunks → grounded `answer`, and saves both messages with sources, stage tokens/cost, intent, question type, and sentiment.
- `POST /api/resume` — multipart upload (`.pdf` or `.docx`, max 4 MB), strips PII (email/phone/address), extracts structured skills/experience/projects with Gemini, queries Alumnx MCP `search_jobs_by_resume`, deterministically ranks the best 5 jobs with verified resume proof lines, offers KB-grounded upskilling if best score < 50, and saves job cards + token usage in Firestore chat history.
- `POST /api/chats/:chatId/messages/:messageId/feedback` — saves changeable human feedback (`happy`, `neutral`, `not_happy`) on a user's own bot reply.
- `POST /api/admin/login` & `GET /api/admin/dashboard` — server-verified `ADMIN_PASSWORD` analytics for `/admin` with rate-limited login attempts and masked PII.

## Security & Deployment

- Publish [firestore.rules](firestore.rules) in Firebase Console to deny all direct browser access to Firestore.
- In Firebase Console → **Authentication → Settings → Authorized domains**, add your Vercel domain (and `localhost` for local dev).
- Add all variables from `.env.example` in Vercel → **Settings → Environment Variables**, then deploy.
