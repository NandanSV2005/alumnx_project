import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Lock,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import type { FeedbackValue, SentimentSource, TokenUsage } from './types/chat';

interface AdminQueryItem {
  messageId: string;
  createdAt: number;
  question: string;
  category: string;
  found: boolean | null;
  sentiment: FeedbackValue | 'not_evaluated';
  sentimentSource: SentimentSource;
  stages: TokenUsage[];
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedCostUsd: number;
}

interface AdminConversationRow {
  chatId: string;
  anonUser: string;
  title: string;
  updatedAt: number;
  queries: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedCostUsd: number;
  sentiment: FeedbackValue | 'not_evaluated';
  sentimentSource: SentimentSource;
  items: AdminQueryItem[];
}

interface AdminDashboardData {
  summary: {
    conversations: number;
    queries: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  questionTypes: Array<{ category: string; count: number }>;
  sentiment: {
    human: { happy: number; neutral: number; not_happy: number };
    ai: { happy: number; neutral: number; not_happy: number };
    notEvaluated: number;
  };
  byStage: Array<{
    stage: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }>;
  byDay: Array<{
    date: string;
    queries: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }>;
  conversations: AdminConversationRow[];
  topMissingSkills: Array<{ skill: string; count: number }>;
  unansweredQuestions: Array<{
    chatId: string;
    anonUser: string;
    question: string;
    createdAt: number;
  }>;
}

const ADMIN_TOKEN_STORAGE_KEY = 'alumnx_admin_token';

function formatCost(usd: number): string {
  if (usd === 0) return '$0.0000';
  if (usd < 0.0001) return `$${usd.toFixed(6)}`;
  return `$${usd.toFixed(4)}`;
}

function sentimentLabel(val: FeedbackValue | 'not_evaluated'): string {
  if (val === 'happy') return 'Happy';
  if (val === 'neutral') return 'Neutral';
  if (val === 'not_happy') return 'Not happy';
  return 'Not evaluated';
}

export default function AdminDashboard() {
  const [token, setToken] = useState<string | null>(() =>
    sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)
  );
  const [password, setPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexUrl, setIndexUrl] = useState<string | null>(null);
  const [expandedChatId, setExpandedChatId] = useState<string | null>(null);

  const fetchDashboard = useCallback(async (authToken: string) => {
    setLoading(true);
    setError(null);
    setIndexUrl(null);
    try {
      const response = await fetch('/api/admin/dashboard', {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      const json = (await response.json().catch(() => null)) as
        | (AdminDashboardData & { error?: string; indexUrl?: string })
        | null;

      if (response.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
        setToken(null);
        setData(null);
        setLoginError(json?.error || 'Session expired. Please sign in again.');
        return;
      }

      if (!response.ok || !json || !json.summary) {
        if (json?.indexUrl) setIndexUrl(json.indexUrl);
        throw new Error(json?.error || `Failed to load dashboard (${response.status}).`);
      }

      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      void fetchDashboard(token);
    }
  }, [token, fetchDashboard]);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password.trim() || loginLoading) return;
    setLoginLoading(true);
    setLoginError(null);

    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = (await response.json().catch(() => null)) as {
        token?: string;
        error?: string;
      } | null;

      if (!response.ok || !json?.token) {
        throw new Error(json?.error || 'Invalid password.');
      }

      sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, json.token);
      setPassword('');
      setToken(json.token);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoginLoading(false);
    }
  }

  function handleLogout() {
    sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    setToken(null);
    setData(null);
    setExpandedChatId(null);
  }

  if (!token) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#F0F2F5] px-4">
        <div className="w-full max-w-sm overflow-hidden rounded-xl bg-white shadow-lg">
          <div className="flex items-center gap-3 bg-[#008069] px-6 py-4 text-white">
            <Lock className="h-5 w-5" />
            <div>
              <h1 className="text-base font-semibold">Admin Dashboard</h1>
              <p className="text-xs text-emerald-100">Alumnx AI Labs Assistant</p>
            </div>
          </div>
          <form onSubmit={handleLogin} className="space-y-4 p-6">
            <div>
              <label
                htmlFor="admin-password"
                className="block text-xs font-medium text-[#3B4A54]"
              >
                Admin password
              </label>
              <input
                id="admin-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoFocus
                placeholder="Enter ADMIN_PASSWORD"
                className="mt-1.5 w-full rounded-lg border border-black/15 px-3 py-2 text-sm text-[#111B21] outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/30"
              />
            </div>

            {loginError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{loginError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loginLoading || !password.trim()}
              className="w-full rounded-lg bg-[#008069] px-4 py-2 text-sm font-medium text-white hover:bg-[#006D59] disabled:opacity-60"
            >
              {loginLoading ? 'Signing in…' : 'Sign in'}
            </button>

            <a
              href="/"
              className="inline-flex items-center gap-1 text-xs text-[#008069] hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to chat
            </a>
          </form>
        </div>
      </div>
    );
  }

  const maxQuestionCount = Math.max(
    1,
    ...(data?.questionTypes.map((q) => q.count) ?? [1])
  );
  const sentimentRows: Array<{
    key: FeedbackValue;
    label: string;
    human: number;
    ai: number;
    barClass: string;
  }> = data
    ? [
        {
          key: 'happy',
          label: 'Happy',
          human: data.sentiment.human.happy,
          ai: data.sentiment.ai.happy,
          barClass: 'bg-emerald-600',
        },
        {
          key: 'neutral',
          label: 'Neutral',
          human: data.sentiment.human.neutral,
          ai: data.sentiment.ai.neutral,
          barClass: 'bg-amber-500',
        },
        {
          key: 'not_happy',
          label: 'Not happy',
          human: data.sentiment.human.not_happy,
          ai: data.sentiment.ai.not_happy,
          barClass: 'bg-rose-600',
        },
      ]
    : [];
  const maxSentimentTotal = Math.max(
    1,
    ...sentimentRows.map((r) => r.human + r.ai),
    data?.sentiment.notEvaluated ?? 0
  );

  return (
    <div className="min-h-[100dvh] bg-[#F0F2F5] text-[#111B21]">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-[#008069] px-4 py-3 text-white shadow-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold sm:text-lg">
              Alumnx AI Labs — Admin Dashboard
            </h1>
            <p className="text-xs text-emerald-100">
              Live Firestore analytics (PII masked)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/"
              className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2.5 py-1.5 text-xs font-medium hover:bg-white/25"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Chat
            </a>
            <button
              type="button"
              onClick={() => void fetchDashboard(token)}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2.5 py-1.5 text-xs font-medium hover:bg-white/25 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2.5 py-1.5 text-xs font-medium hover:bg-white/25"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <span>{error}</span>
            </div>
            {indexUrl && (
              <p className="mt-2 text-xs">
                Create the required Firestore index here:{' '}
                <a
                  href={indexUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium underline"
                >
                  Open Firebase Console Index Link
                </a>
              </p>
            )}
          </div>
        )}

        {loading && !data ? (
          <div className="rounded-xl bg-white p-8 text-center text-sm text-[#54656F] shadow-xs">
            Loading analytics from Firestore…
          </div>
        ) : data ? (
          <>
            {/* Summary cards */}
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-white p-4 shadow-xs">
                <p className="text-xs text-[#667781]">Conversations</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {data.summary.conversations.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl bg-white p-4 shadow-xs">
                <p className="text-xs text-[#667781]">Queries</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {data.summary.queries.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl bg-white p-4 shadow-xs">
                <p className="text-xs text-[#667781]">Total Tokens</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {data.summary.totalTokens.toLocaleString()}
                </p>
                <p className="mt-0.5 text-[11px] text-[#667781] tabular-nums">
                  In {data.summary.inputTokens.toLocaleString()} · Out{' '}
                  {data.summary.outputTokens.toLocaleString()} · Think{' '}
                  {data.summary.thinkingTokens.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl bg-white p-4 shadow-xs">
                <p className="text-xs text-[#667781]">Estimated Cost</p>
                <p className="mt-1 text-2xl font-bold text-[#008069] tabular-nums">
                  {formatCost(data.summary.estimatedCostUsd)}
                </p>
              </div>
            </section>

            {/* Question types + Sentiment chart */}
            <section className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-[#111B21]">Question Types</h2>
                <div className="mt-4 space-y-3">
                  {data.questionTypes.map((qt) => (
                    <div key={qt.category}>
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-[#3B4A54]">{qt.category}</span>
                        <span className="tabular-nums text-[#667781]">{qt.count}</span>
                      </div>
                      <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-[#F0F2F5]">
                        <div
                          className="h-full rounded-full bg-[#008069]"
                          style={{
                            width: `${Math.round((qt.count / maxQuestionCount) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl bg-white p-5 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#111B21]">
                    Sentiment (Human vs AI)
                  </h2>
                  <div className="flex items-center gap-3 text-[11px] text-[#54656F]">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#008069]" />
                      Human provided
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#008069]/35" />
                      AI evaluated
                    </span>
                  </div>
                </div>
                <div className="mt-4 space-y-3">
                  {sentimentRows.map((row) => {
                    const total = row.human + row.ai;
                    return (
                      <div key={row.key}>
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-[#3B4A54]">{row.label}</span>
                          <span className="tabular-nums text-[#667781]">
                            Human: {row.human} · AI: {row.ai} (Total: {total})
                          </span>
                        </div>
                        <div className="mt-1 flex h-2.5 w-full overflow-hidden rounded-full bg-[#F0F2F5]">
                          <div
                            className={row.barClass}
                            style={{
                              width: `${Math.round((row.human / maxSentimentTotal) * 100)}%`,
                            }}
                            title={`Human provided: ${row.human}`}
                          />
                          <div
                            className={`${row.barClass} opacity-35`}
                            style={{
                              width: `${Math.round((row.ai / maxSentimentTotal) * 100)}%`,
                            }}
                            title={`AI evaluated: ${row.ai}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <div className="pt-1 text-xs text-[#667781]">
                    Not evaluated:{' '}
                    <span className="font-semibold text-[#3B4A54] tabular-nums">
                      {data.sentiment.notEvaluated}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Tokens & Cost by Stage + by Day */}
            <section className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-[#111B21]">
                  Tokens &amp; Cost by Stage
                </h2>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-black/10 text-[#667781]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Stage</th>
                        <th className="py-2 pr-3 font-medium">Calls</th>
                        <th className="py-2 pr-3 font-medium">In</th>
                        <th className="py-2 pr-3 font-medium">Out</th>
                        <th className="py-2 pr-3 font-medium">Think</th>
                        <th className="py-2 font-medium text-right">Est. Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/5 tabular-nums">
                      {data.byStage.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-4 text-center text-[#667781]">
                            No stage usage recorded yet.
                          </td>
                        </tr>
                      ) : (
                        data.byStage.map((st) => (
                          <tr key={st.stage}>
                            <td className="py-2 pr-3 font-medium">{st.stage}</td>
                            <td className="py-2 pr-3">{st.calls}</td>
                            <td className="py-2 pr-3">{st.inputTokens.toLocaleString()}</td>
                            <td className="py-2 pr-3">{st.outputTokens.toLocaleString()}</td>
                            <td className="py-2 pr-3">
                              {st.thinkingTokens.toLocaleString()}
                            </td>
                            <td className="py-2 text-right font-medium">
                              {formatCost(st.estimatedCostUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-[#111B21]">
                  Tokens &amp; Cost by Day
                </h2>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-black/10 text-[#667781]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Date</th>
                        <th className="py-2 pr-3 font-medium">Queries</th>
                        <th className="py-2 pr-3 font-medium">In</th>
                        <th className="py-2 pr-3 font-medium">Out</th>
                        <th className="py-2 font-medium text-right">Est. Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/5 tabular-nums">
                      {data.byDay.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-[#667781]">
                            No daily usage recorded yet.
                          </td>
                        </tr>
                      ) : (
                        data.byDay.map((d) => (
                          <tr key={d.date}>
                            <td className="py-2 pr-3 font-medium">{d.date}</td>
                            <td className="py-2 pr-3">{d.queries}</td>
                            <td className="py-2 pr-3">{d.inputTokens.toLocaleString()}</td>
                            <td className="py-2 pr-3">{d.outputTokens.toLocaleString()}</td>
                            <td className="py-2 text-right font-medium">
                              {formatCost(d.estimatedCostUsd)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>

            {/* Per-conversation table with drill-down */}
            <section className="rounded-xl bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-[#111B21]">
                Conversations (click a row for per-query &amp; per-stage breakdown)
              </h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-black/10 text-[#667781]">
                    <tr>
                      <th className="py-2 pr-3 font-medium">User / Chat</th>
                      <th className="py-2 pr-3 font-medium">Queries</th>
                      <th className="py-2 pr-3 font-medium">Tokens In / Out</th>
                      <th className="py-2 pr-3 font-medium">Cost</th>
                      <th className="py-2 pr-3 font-medium">Sentiment</th>
                      <th className="py-2 font-medium">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5">
                    {data.conversations.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-4 text-center text-[#667781]">
                          No conversations found in Firestore.
                        </td>
                      </tr>
                    ) : (
                      data.conversations.map((conv) => {
                        const isOpen = expandedChatId === conv.chatId;
                        return (
                          <tr key={conv.chatId} className="align-top">
                            <td colSpan={6} className="p-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedChatId(isOpen ? null : conv.chatId)
                                }
                                className="grid w-full grid-cols-6 items-center gap-2 px-1 py-2.5 text-left hover:bg-[#F7F8FA]"
                              >
                                <span className="col-span-1 flex items-center gap-1.5 font-medium text-[#111B21]">
                                  {isOpen ? (
                                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#008069]" />
                                  ) : (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#667781]" />
                                  )}
                                  <span className="truncate">
                                    {conv.anonUser} · {conv.title}
                                  </span>
                                </span>
                                <span className="tabular-nums">{conv.queries}</span>
                                <span className="tabular-nums">
                                  {conv.inputTokens.toLocaleString()} /{' '}
                                  {conv.outputTokens.toLocaleString()}
                                </span>
                                <span className="font-medium tabular-nums">
                                  {formatCost(conv.estimatedCostUsd)}
                                </span>
                                <span>{sentimentLabel(conv.sentiment)}</span>
                                <span className="text-[#54656F]">
                                  {conv.sentimentSource}
                                </span>
                              </button>

                              {isOpen && (
                                <div className="border-t border-black/5 bg-[#F7F8FA] px-4 py-3 space-y-2">
                                  {conv.items.length === 0 ? (
                                    <p className="text-xs text-[#667781]">
                                      No queries in this conversation.
                                    </p>
                                  ) : (
                                    conv.items.map((item, idx) => (
                                      <div
                                        key={item.messageId}
                                        className="rounded-lg border border-black/10 bg-white p-3 text-xs"
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <p className="font-medium text-[#111B21]">
                                            Q{idx + 1}: {item.question}
                                          </p>
                                          <span className="rounded bg-[#E7F3EE] px-2 py-0.5 text-[11px] font-medium text-[#006D59]">
                                            {item.category}
                                          </span>
                                        </div>
                                        <p className="mt-1 text-[#54656F] tabular-nums">
                                          Sentiment: {sentimentLabel(item.sentiment)} (
                                          {item.sentimentSource}) · Query total: in{' '}
                                          {item.inputTokens.toLocaleString()} · out{' '}
                                          {item.outputTokens.toLocaleString()} · think{' '}
                                          {item.thinkingTokens.toLocaleString()} ·{' '}
                                          {formatCost(item.estimatedCostUsd)}
                                        </p>
                                        {item.stages.length > 0 && (
                                          <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] text-[#667781] tabular-nums">
                                            {item.stages.map((st, sIdx) => (
                                              <span
                                                key={`${item.messageId}-s-${sIdx}`}
                                                className="rounded bg-[#F0F2F5] px-2 py-0.5"
                                              >
                                                {st.stage}: in {st.inputTokens} · out{' '}
                                                {st.outputTokens} · think {st.thinkingTokens}{' '}
                                                · {formatCost(st.estimatedCostUsd)}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    ))
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Top Missing Skills + Unanswered Questions */}
            <section className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-[#111B21]">
                  Top Missing Skills
                </h2>
                {data.topMissingSkills.length === 0 ? (
                  <p className="mt-3 text-xs text-[#667781]">
                    No missing skills recorded from resume job matches yet.
                  </p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {data.topMissingSkills.map((ms) => (
                      <span
                        key={ms.skill}
                        className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs text-rose-800"
                      >
                        <span className="font-medium">{ms.skill}</span>
                        <span className="rounded-full bg-rose-200/70 px-1.5 text-[11px] tabular-nums">
                          {ms.count}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-[#111B21]">
                  Unanswered Questions
                </h2>
                {data.unansweredQuestions.length === 0 ? (
                  <p className="mt-3 text-xs text-[#667781]">
                    No unanswered questions recorded yet.
                  </p>
                ) : (
                  <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto text-xs">
                    {data.unansweredQuestions.map((uq, idx) => (
                      <li
                        key={`${uq.chatId}-${idx}`}
                        className="rounded-md border border-black/5 bg-[#F7F8FA] px-3 py-2"
                      >
                        <p className="text-[#111B21]">{uq.question}</p>
                        <p className="mt-0.5 text-[11px] text-[#667781]">
                          {uq.anonUser} · {new Date(uq.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
