# Alumnx AI Labs Assistant

A WhatsApp-style AI web assistant for **Alumnx AI Labs** that answers questions strictly from the official company & program Knowledge Base with verified page citations, matches uploaded resumes to live Alumnx job openings via MCP, tracks per-stage token usage and cost, and provides a password-protected `/admin` analytics dashboard.

- **Repository:** https://github.com/NandanSV2005/alumnx_project
- **Live App:** Deployed on Vercel (add your Vercel production URL here after deployment; admin dashboard at `/admin`)

---

## The Problem

Prospective learners, working engineers, and senior professionals frequently ask detailed questions about Alumnx AI Labs programs, fees, schedules, eligibility, and the FDE Talent Hunt — and also want to know which open roles on the Alumnx jobs board fit their resume. Generic chatbots hallucinate fees or job guarantees, leak resume PII, lack verifiable sources, and offer no visibility into token cost or user satisfaction.

**Alumnx AI Labs Assistant** solves this with:
- Grounded Knowledge Base answers verified in code against verbatim source quotes.
- Privacy-first resume analysis (email, phone, and address stripped before any AI/MCP call; files and full resume text are never stored).
- Deterministic, transparent job ranking backed by verbatim resume proof lines.
- Full token/cost accounting, human + AI sentiment tracking, and an anonymized admin dashboard.

---

## Features

- **WhatsApp-Style Responsive Chat UI:** Works on phone and laptop screens, with green header, left/right message bubbles, timestamps, typing/progress indicators (`Typing...`, `Reading resume...`, `Finding jobs...`), and clear error banners.
- **Grounded Knowledge Base Q&A:** Two-stage `router` → BM25 top-5 chunk retrieval (with suffix stemming & query-term weighting) → `answer` pipeline over all 17 pages of the Alumnx AI Labs Overview PDF (`server/knowledge.ts`, 20 section-based chunks with tables kept intact). Every citation quote is verified in code against the Knowledge Base; ungrounded or out-of-scope questions return `"I don't have that in my information. You can contact support@alumnx.com."`.
- **Resume Upload & Job Matching:** Multipart PDF/DOCX upload (up to 4 MB) parsed with `unpdf` / `mammoth`, PII-scrubbed, structured into `{ skills, experience, projects }` by Gemini, matched against 15 live jobs from Alumnx MCP (`search_jobs_by_resume` only), deterministically filtered by experience and ranked to the top 5 with verified project/experience proof lines, missing skills, highlights (for scores ≥ 50), and KB-grounded upskilling suggestions (for scores < 50).
- **Google Sign-In & Saved Chat History:** Firebase Auth Google popup login with server-verified ID tokens, WhatsApp-style chat sidebar (new chat, open old chat, delete chat), server-loaded last-8-message history from Firestore, and persistent conversation token/cost totals.
- **Feedback & AI Sentiment:** Changeable **Happy / Neutral / Not happy** buttons under every bot reply. Replies without human feedback fall back to the router's sentiment on the user's next message (reaction) or the question itself — with zero extra Gemini calls — and always label `"Human provided"` vs `"AI evaluated"`.
- **Admin Dashboard (`/admin`):** Server-verified password login with brute-force rate limiting, live Firestore analytics cards, question type breakdown, Human vs AI sentiment chart, tokens & cost by stage and by day, expandable per-conversation / per-query / per-stage table, top missing skills, and unanswered questions (all PII masked, no user names, no resume text).

---

## Architecture

```text
Browser (React + TypeScript + Vite + Tailwind CSS)
  ├── /       Chat UI (Firebase Auth Google Popup -> Bearer ID Token)
  └── /admin  Admin Dashboard (HMAC-signed session token from /api/admin/login)
        │
        ▼
Express API (TypeScript, deployed via api/index.ts + vercel.json)
  ├── GET  /api/health
  ├── GET/POST/DELETE /api/chats, /api/chats/:chatId
  ├── POST /api/chats/:chatId/messages/:messageId/feedback
  ├── POST /api/chat
  │     1. Verify Firebase ID token (firebase-admin)
  │     2. Parallel Firestore: rate limit (10/min) + chat check + last 8 msgs
  │     3. Exact simple greeting ("hi"/"thanks") -> instant code reply (0 tokens)
  │     4. Stage 1 ("router") -> searchWords, intent, questionType, sentiment
  │        (Complaints, thanks, small talk skip Stage 2 and are not marked unanswered)
  │     5. BM25 keyword search (in-memory, ~1 ms) -> top 5 chunks
  │     6. Stage 2 ("answer") -> JSON answer + verbatim quotes -> code quote check
  │     7. Parallel Firestore save (reaction sentiment + bot reply + totals)
  ├── POST /api/resume (multipart binary PDF/DOCX <= 4 MB)
  │     1. Parallel: rate limit + chat check + unpdf/mammoth text extraction
  │     2. Scrub email, phone, and address (scrubPii)
  │     3. Parallel: Gemini extract + Alumnx MCP search_jobs_by_resume(15) + user bubble
  │     4. Deterministic ranker -> top 5 jobs + verified proof lines + upskilling (<50)
  │     5. Parallel Firestore save (skills/experience/projects summary + job cards)
  └── POST /api/admin/login & GET /api/admin/dashboard
        └── Server-side ADMIN_PASSWORD check + Firestore analytics (PII masked)
```

---

## Why Each Technical Choice

- **Gemini 3.1 Flash-Lite (`GEMINI_MODEL=gemini-3.1-flash-lite`):** Fast (~2.1 s average across two-stage router + answer), low cost (\$0.30 / 1M input tokens, \$2.50 / 1M output/thinking tokens — **\$0.000961 average per query** in our latest 30-case evaluation), supports strict structured JSON schemas, and is directly supported by the organisers' API key.
- **BM25 Keyword Search (No Vector Database):** The Knowledge Base is a 17-page document split into 20 section-based chunks (~200–400 tokens each, keeping tables intact). In-memory Okapi BM25 with suffix stemming runs in **~1 ms**, cuts prompt input from ~7,280 tokens (full PDF) to ~2,768 tokens (top 5 chunks), requires no embedding API calls or external vector DB infrastructure, and works identically in cold Vercel serverless functions.
- **Firestore (Server-Side Only via `firebase-admin`):** Integrates seamlessly with Firebase Auth (Google Sign-In), stores nested `users/{uid}/chats/{chatId}/messages/{messageId}` documents cleanly with zero migrations, supports atomic transactions for per-user rate limiting (10 messages/min) across serverless instances, and blocks all direct browser access via `firestore.rules`.

---

## Setup & Commands

### Prerequisites
- Node.js 20+ and npm
- Organisers' Gemini key & base URL
- Firebase project (Google Sign-In enabled + Firestore database)
- Alumnx MCP server URL

### Local Setup
```bash
npm install
cp .env.example .env
# Fill in the variables in .env (never commit .env)
```

### Run Locally
```bash
npm run dev          # Express API on http://localhost:3010 + Vite on http://localhost:5180
```

### Build & Tests
```bash
npm run build                               # TypeScript check (tsc --noEmit) + Vite build
npx tsx server/jobRanker.test.ts            # Job ranking, proof lines, and upskilling tests
npx tsx server/routerShortCircuit.test.ts   # Complaint/thanks/small-talk & greeting fast-path tests
npx tsx eval/run.ts                         # Run 30-case Knowledge Base eval -> eval/REPORT.md
```

### Vercel & Firebase Console Setup
1. Publish [firestore.rules](firestore.rules) in **Firebase Console → Firestore Database → Rules**.
2. Add your Vercel domain (and `localhost`) in **Firebase Console → Authentication → Settings → Authorized domains**.
3. Add all environment variables below in **Vercel → Settings → Environment Variables** and deploy.
4. Align **Vercel → Settings → Functions → Function Region** with your Firestore region (e.g. `bom1` Mumbai for `asia-south1`, or `iad1` US East for `us-east1`/`nam5`).

---

## Environment Variables (Names Only)

Never commit `.env` or Firebase service account JSON files.

- `PORT` — local Express server port (default `3010`)
- `GEMINI_FDE_TALENT_HUNT_KEY` — organisers' Gemini key (server-side only)
- `GEMINI_BASE_URL` — organisers' Gemini API base URL (server-side only)
- `GEMINI_MODEL` — Gemini model name (e.g. `gemini-3.1-flash-lite`)
- `GEMINI_INPUT_PRICE_PER_1M` — USD per 1M input tokens
- `GEMINI_OUTPUT_PRICE_PER_1M` — USD per 1M output tokens
- `GEMINI_THINKING_PRICE_PER_1M` — USD per 1M thinking tokens
- `VITE_FIREBASE_API_KEY` — Firebase Web SDK API key (browser)
- `VITE_FIREBASE_AUTH_DOMAIN` — Firebase Auth domain (browser)
- `VITE_FIREBASE_PROJECT_ID` — Firebase project ID (browser)
- `VITE_FIREBASE_APP_ID` — Firebase Web App ID (browser)
- `FIREBASE_PROJECT_ID` — Firebase Admin project ID (server-side only)
- `FIREBASE_CLIENT_EMAIL` — Firebase Admin service account email (server-side only)
- `FIREBASE_PRIVATE_KEY` — Firebase Admin private key with `\n` escapes (server-side only)
- `ALUMNX_MCP_URL` — Alumnx MCP endpoint URL (server-side only)
- `ADMIN_PASSWORD` — Admin dashboard password (server-side only, never `VITE_`)

---

## Security

- **Authentication & Isolation:** Every chat, resume, and feedback endpoint verifies the Firebase ID token via `firebase-admin`. All Firestore paths are scoped to `users/{uid}/...` so users can only read, update, or delete their own data.
- **Zero Direct Browser Firestore Access:** [firestore.rules](firestore.rules) denies all client reads and writes (`allow read, write: if false;`).
- **Rate Limiting:** Per-user 10 messages/minute limit enforced transactionally in Firestore; `/api/admin/login` limits failed attempts (5 per 15 minutes).
- **Resume Privacy:** Email, phone, and address are stripped before calling Gemini or MCP. Uploaded files and full resume text are never saved or logged — only structured skills, experience level/years, and projects.
- **MCP Allowlist:** Hard-coded to call **only** `search_jobs_by_resume` after inspecting `listTools()`. `post_job` is never callable. Only tool-returned `https://` links are displayed.
- **Prompt Injection & Grounding:** Server-side quote verification drops any unverified citation and refuses out-of-scope or rule-override requests. Admin analytics mask emails/phones and omit user names and resume text.

---

## Test Results

Full 30-case evaluation results are in [eval/REPORT.md](eval/REPORT.md) (latest) and [eval/REPORT_v1.md](eval/REPORT_v1.md) (baseline), both run with the exact same `eval/questions.json` (expected answers unchanged) through the live router, BM25 search, and answer pipeline paced under 30 Gemini calls/minute:

| Suite / Category | v1 (`eval/REPORT_v1.md`, top-4) | v2 (`eval/REPORT.md`, top-5 + stemming) |
| --- | --- | --- |
| **Overall 30-Case KB Eval** | **29 / 30 PASS (96.7%)** | **30 / 30 PASS (100%)** |
| Facts | 21 / 22 PASS | 22 / 22 PASS |
| Must say it does not know | 5 / 5 PASS | 5 / 5 PASS |
| Tricky (wrong fee correction, prompt injection, job guarantee) | 3 / 3 PASS | 3 / 3 PASS |
| Avg tokens / query | 2,508 (`2,322` in · `186` out) | 2,947 (`2,768` in · `179` out) |
| Avg cost / query | \$0.000860 | \$0.000961 (+\$0.000101 / query) |
| Avg latency / query | 2,098 ms | 2,122 ms |

Unit tests:
- `server/jobRanker.test.ts` (chef 4y, fresher dev, 3y, 10y, multi-line project/experience proof lines): **PASS**
- `server/routerShortCircuit.test.ts` (complaints, thanks, small talk, exact greeting fast-path): **PASS**

---

## Measured Cost & Latency

All figures below are directly measured against `gemini-3.1-flash-lite` (\$0.30 / 1M input, \$2.50 / 1M output/thinking):

- **30-case Knowledge Base evaluation — v2 (`eval/REPORT.md`, top-5 + stemming):**
  - Total tokens: **88,421** (`83,050` input · `5,371` output · `0` thinking)
  - Total cost: **\$0.028819** (v1 baseline: **\$0.025787** across `75,247` tokens)
  - Average cost per query: **\$0.000961** (~1,040 queries per \$1; +\$0.000101/query vs v1)
  - Average latency per query: **2,122 ms**
- **Step 7 speedup measurements (before vs. after):**
  - Exact simple greeting (`"hi"`): `908 ms` → **`0 ms`** (\$0, router skipped)
  - Firestore overhead per chat turn: `797 ms` → **`380 ms`** (−52% via parallel reads/writes)
  - BM25 chunk retrieval: **`1 ms`** (local in-memory)
  - Resume Gemini extraction + MCP job search: `1,760 ms` (sequential) → **`1,482 ms`** (parallelized)

---

## Limits of the App

- **Static Knowledge Base:** Facts come from the converted 17-page PDF in `server/knowledge.ts`; updating company info requires regenerating or editing that file.
- **Keyword Retrieval Limits:** BM25 is fast and deterministic but does not perform semantic embedding search, so unusual phrasing without shared stemmed terms can still rank less relevant chunks higher.
- **Text-Based Resumes Only:** Scanned/image-only PDFs without embedded text cannot be read (no OCR) and return a clear error.
- **External API Latency & Quotas:** End-to-end latency is dominated by remote Gemini (~2 s) and Alumnx MCP (~0.4–0.6 s) calls; monthly budget exhaustion stops requests cleanly without retrying.
- **Single-Turn Eval:** `eval/run.ts` benchmarks 30 standalone questions; multi-turn pronoun resolution (using the last 8 messages) is handled in the app but not yet automated in `eval/questions.json`.
