import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Briefcase,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  GraduationCap,
  LogOut,
  Menu,
  MessageSquarePlus,
  Paperclip,
  SendHorizontal,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { authedFetch } from './lib/api';
import {
  getFirebaseAuth,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';
import type {
  ChatMessage,
  ChatSummary,
  ConversationTotals,
  FeedbackValue,
  FileAttachment,
  RankedJobRecommendation,
  ResumeSummary,
  SentimentSource,
  SourceCitation,
  TokenUsage,
  UpskillingRecommendation,
} from './types/chat';

const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB
const ALLOWED_EXTENSIONS = ['.pdf', '.docx'] as const;

const ROLE_OPTIONS = [
  'AI/ML',
  'Web development',
  'Data',
  'Software / Backend',
  'Forward Deployed Engineer',
  'DevOps / Cloud',
  'Other',
] as const;
const LOCATION_OPTIONS = [
  'Bengaluru',
  'Hyderabad',
  'Pune',
  'Chennai',
  'Delhi NCR',
  'Mumbai',
  'Anywhere in India',
  'Outside India',
] as const;
const WORK_MODE_OPTIONS = ['Remote', 'Hybrid', 'Office', 'Any'] as const;

type RoleOption = (typeof ROLE_OPTIONS)[number];
type LocationOption = (typeof LOCATION_OPTIONS)[number];
type WorkModeOption = (typeof WORK_MODE_OPTIONS)[number];

function formatTime(input: Date | number): string {
  const date = typeof input === 'number' ? new Date(input) : input;
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatChatListTime(epochMs: number): string {
  const date = new Date(epochMs);
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    return formatTime(date);
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCost(usd: number): string {
  if (usd === 0) return '$0.0000';
  if (usd < 0.0001) return `$${usd.toFixed(6)}`;
  return `$${usd.toFixed(4)}`;
}

function getAllowedExtension(fileName: string): '.pdf' | '.docx' | null {
  const lower = fileName.toLowerCase();
  for (const ext of ALLOWED_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return ext;
    }
  }
  return null;
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

interface StoredMessageDto {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  createdAt: number;
  attachment?: FileAttachment;
  found?: boolean;
  sources?: SourceCitation[];
  stages?: TokenUsage[];
  usage?: TokenUsage;
  intent?: string;
  questionType?: string;
  sentiment?: string;
  humanFeedback?: FeedbackValue;
  aiReactionSentiment?: FeedbackValue;
  aiQuestionSentiment?: FeedbackValue;
  resumeSummary?: ResumeSummary;
  jobRecommendations?: RankedJobRecommendation[];
  upskilling?: UpskillingRecommendation | null;
}

interface ChatApiResponse {
  chatId?: string;
  chat?: ChatSummary;
  userMessage?: StoredMessageDto;
  botMessage?: StoredMessageDto;
  answer?: string;
  found?: boolean;
  sources?: SourceCitation[];
  router?: {
    sentiment?: string;
  };
  stages?: TokenUsage[];
  usage?: TokenUsage;
  totals?: ConversationTotals;
  resumeSummary?: ResumeSummary;
  jobRecommendations?: RankedJobRecommendation[];
  upskilling?: UpskillingRecommendation | null;
  error?: string;
}

function mapRawSentiment(raw?: string): FeedbackValue | null {
  if (!raw) return null;
  const lower = raw.toLowerCase().trim();
  if (lower === 'positive' || lower === 'happy') return 'happy';
  if (lower === 'neutral') return 'neutral';
  if (lower === 'negative' || lower === 'not_happy') return 'not_happy';
  return null;
}

function resolveSentimentDisplay(msg: ChatMessage): {
  value: FeedbackValue | 'not_evaluated';
  label: string;
  source: SentimentSource;
} {
  const toLabel = (v: FeedbackValue): string =>
    v === 'happy' ? 'Happy' : v === 'neutral' ? 'Neutral' : 'Not happy';

  if (msg.humanFeedback) {
    return {
      value: msg.humanFeedback,
      label: toLabel(msg.humanFeedback),
      source: 'Human provided',
    };
  }
  if (msg.aiReactionSentiment) {
    return {
      value: msg.aiReactionSentiment,
      label: toLabel(msg.aiReactionSentiment),
      source: 'AI evaluated',
    };
  }
  const qSent = msg.aiQuestionSentiment ?? mapRawSentiment(msg.sentiment);
  if (qSent) {
    return {
      value: qSent,
      label: toLabel(qSent),
      source: 'AI evaluated',
    };
  }
  return {
    value: 'not_evaluated',
    label: 'Not evaluated',
    source: 'Not evaluated',
  };
}

function dtoToMessage(dto: StoredMessageDto): ChatMessage {
  return {
    id: dto.id,
    sender: dto.sender,
    text: dto.text,
    createdAt: dto.createdAt,
    timestamp: formatTime(dto.createdAt),
    attachment: dto.attachment,
    found: dto.found,
    sources: dto.sources,
    stages: dto.stages,
    usage: dto.usage,
    intent: dto.intent,
    questionType: dto.questionType,
    sentiment: dto.sentiment,
    humanFeedback: dto.humanFeedback,
    aiReactionSentiment: dto.aiReactionSentiment,
    aiQuestionSentiment: dto.aiQuestionSentiment,
    resumeSummary: dto.resumeSummary,
    jobRecommendations: dto.jobRecommendations,
    upskilling: dto.upskilling,
  };
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [typingLabel, setTypingLabel] = useState<string>('Typing...');
  const [error, setError] = useState<string | null>(null);
  const [openSources, setOpenSources] = useState<Record<string, boolean>>({});
  const [pendingResume, setPendingResume] = useState<{
    file: File;
    extension: '.pdf' | '.docx';
  } | null>(null);
  const [refineOpenForMsgId, setRefineOpenForMsgId] = useState<string | null>(null);
  const [refineRole, setRefineRole] = useState<RoleOption>('AI/ML');
  const [refineCustomRole, setRefineCustomRole] = useState('');
  const [refineLocation, setRefineLocation] = useState<LocationOption>('Bengaluru');
  const [refineWorkMode, setRefineWorkMode] = useState<WorkModeOption>('Any');

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isFirebaseConfigured) {
      setAuthError(
        'Firebase client config (VITE_FIREBASE_*) is missing. Add it to your environment variables.'
      );
      setAuthLoading(false);
      return;
    }

    const auth = getFirebaseAuth();
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthLoading(false);
      if (!firebaseUser) {
        setChats([]);
        setActiveChatId(null);
        setMessages([]);
        setOpenSources({});
        setError(null);
      }
    });

    return () => unsubscribe();
  }, []);

  const loadChatMessages = useCallback(async (chatId: string) => {
    setMessagesLoading(true);
    setError(null);
    try {
      const response = await authedFetch(`/api/chats/${encodeURIComponent(chatId)}`);
      const data = (await response.json().catch(() => null)) as {
        chat?: ChatSummary;
        messages?: StoredMessageDto[];
        error?: string;
      } | null;

      if (!response.ok || !data) {
        throw new Error(data?.error || 'Failed to load chat.');
      }

      setActiveChatId(chatId);
      setMessages(Array.isArray(data.messages) ? data.messages.map(dtoToMessage) : []);
      setOpenSources({});
      if (data.chat) {
        setChats((prev) => {
          const exists = prev.some((c) => c.id === data.chat!.id);
          if (!exists) return [data.chat!, ...prev];
          return prev.map((c) => (c.id === data.chat!.id ? data.chat! : c));
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load chat.';
      setError(msg);
    } finally {
      setMessagesLoading(false);
    }
  }, []);

  const loadChats = useCallback(async () => {
    setChatsLoading(true);
    setError(null);
    try {
      const response = await authedFetch('/api/chats');
      const data = (await response.json().catch(() => null)) as {
        chats?: ChatSummary[];
        error?: string;
      } | null;

      if (!response.ok || !data) {
        throw new Error(data?.error || 'Failed to load saved chats.');
      }

      const list = Array.isArray(data.chats) ? data.chats : [];
      setChats(list);

      if (list.length > 0) {
        await loadChatMessages(list[0].id);
      } else {
        setActiveChatId(null);
        setMessages([]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load chats.';
      setError(msg);
    } finally {
      setChatsLoading(false);
    }
  }, [loadChatMessages]);

  useEffect(() => {
    if (user) {
      void loadChats();
    }
  }, [user, loadChats]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? null,
    [chats, activeChatId]
  );

  // Use persisted chat totals from Firestore (stays exact after refresh and includes failed-call usage)
  const conversationTotals = useMemo(() => {
    if (activeChat && activeChat.totals.queryCount > 0) {
      return activeChat.totals;
    }

    let inputTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let queryCount = 0;

    for (const msg of messages) {
      if (msg.usage) {
        inputTokens += msg.usage.inputTokens;
        outputTokens += msg.usage.outputTokens;
        thinkingTokens += msg.usage.thinkingTokens;
        totalTokens += msg.usage.totalTokens;
        estimatedCostUsd += msg.usage.estimatedCostUsd;
        queryCount += 1;
      }
    }

    return {
      inputTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      estimatedCostUsd,
      queryCount,
    };
  }, [activeChat, messages]);

  async function handleSignIn() {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Google sign-in failed. Please try again.';
      setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    setError(null);
    try {
      await signOutUser();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sign out.';
      setError(msg);
    }
  }

  async function handleNewChat() {
    if (isTyping) return;
    setError(null);
    try {
      const response = await authedFetch('/api/chats', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const data = (await response.json().catch(() => null)) as {
        chat?: ChatSummary;
        error?: string;
      } | null;

      if (!response.ok || !data?.chat) {
        throw new Error(data?.error || 'Failed to create new chat.');
      }

      setChats((prev) => [data.chat!, ...prev]);
      setActiveChatId(data.chat.id);
      setMessages([]);
      setOpenSources({});
      setMobileSidebarOpen(false);
      textInputRef.current?.focus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create new chat.';
      setError(msg);
    }
  }

  async function handleSelectChat(chatId: string) {
    if (isTyping) return;
    setMobileSidebarOpen(false);
    if (chatId === activeChatId) return;
    await loadChatMessages(chatId);
  }

  async function handleDeleteChat(chatId: string) {
    if (isTyping) return;
    setError(null);
    try {
      const response = await authedFetch(`/api/chats/${encodeURIComponent(chatId)}`, {
        method: 'DELETE',
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;

      if (!response.ok) {
        throw new Error(data?.error || 'Failed to delete chat.');
      }

      const remaining = chats.filter((c) => c.id !== chatId);
      setChats(remaining);

      if (activeChatId === chatId) {
        if (remaining.length > 0) {
          await loadChatMessages(remaining[0].id);
        } else {
          setActiveChatId(null);
          setMessages([]);
          setOpenSources({});
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete chat.';
      setError(msg);
    }
  }

  function toggleSources(messageId: string) {
    setOpenSources((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }));
  }

  async function handleFeedback(messageId: string, feedback: FeedbackValue) {
    if (!activeChatId) return;
    setError(null);

    // Optimistic update
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, humanFeedback: feedback } : m))
    );

    try {
      const response = await authedFetch(
        `/api/chats/${encodeURIComponent(activeChatId)}/messages/${encodeURIComponent(messageId)}/feedback`,
        {
          method: 'POST',
          body: JSON.stringify({ feedback }),
        }
      );
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || 'Failed to save feedback.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save feedback.';
      setError(msg);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isTyping) return;

    setError(null);
    setInput('');

    const optimisticUserId = createId();
    const optimisticUserMessage: ChatMessage = {
      id: optimisticUserId,
      sender: 'user',
      text: trimmed,
      timestamp: formatTime(new Date()),
    };

    setMessages((prev) => [...prev, optimisticUserMessage]);
    setTypingLabel('Typing...');
    setIsTyping(true);

    try {
      const response = await authedFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          ...(activeChatId ? { chatId: activeChatId } : {}),
          message: trimmed,
        }),
      });

      const data = (await response.json().catch(() => null)) as ChatApiResponse | null;

      if (!response.ok || !data || typeof data.answer !== 'string') {
        if (data?.totals && (data.chatId || activeChatId)) {
          const targetId = data.chatId ?? activeChatId!;
          setChats((prev) =>
            prev.map((c) => (c.id === targetId ? { ...c, totals: data.totals! } : c))
          );
        }
        const errorMessage =
          data?.error || `Request failed with status ${response.status}.`;
        throw new Error(errorMessage);
      }

      const savedChatId = data.chatId ?? activeChatId;
      if (savedChatId) {
        setActiveChatId(savedChatId);
      }

      if (data.chat) {
        const updatedChat = data.chat;
        setChats((prev) => {
          const filtered = prev.filter((c) => c.id !== updatedChat.id);
          return [updatedChat, ...filtered];
        });
      }

      const botMessage: ChatMessage = data.botMessage
        ? dtoToMessage(data.botMessage)
        : {
            id: createId(),
            sender: 'bot',
            text: data.answer,
            found: data.found,
            sources: Array.isArray(data.sources) ? data.sources : [],
            stages: Array.isArray(data.stages) ? data.stages : undefined,
            usage: data.usage,
            timestamp: formatTime(new Date()),
          };

      const reactionSentiment = mapRawSentiment(data.router?.sentiment);

      setMessages((prev) => {
        const replaced = data.userMessage
          ? prev.map((m) =>
              m.id === optimisticUserId ? dtoToMessage(data.userMessage!) : m
            )
          : prev;

        // Reflect next-message AI reaction sentiment on the previous bot reply immediately
        if (reactionSentiment) {
          for (let i = replaced.length - 1; i >= 0; i--) {
            if (replaced[i].sender === 'bot') {
              replaced[i] = {
                ...replaced[i],
                aiReactionSentiment: reactionSentiment,
              };
              break;
            }
          }
        }

        return [...replaced, botMessage];
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reach the server. Please try again.';
      setError(`Could not send message: ${message}`);
    } finally {
      setIsTyping(false);
      textInputRef.current?.focus();
    }
  }

  function handleAttachClick() {
    setError(null);
    fileInputRef.current?.click();
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file) return;

    const extension = getAllowedExtension(file.name);
    if (!extension) {
      setError('Only .pdf and .docx files are allowed.');
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      setError('File is too large. Maximum allowed size is 4 MB.');
      return;
    }

    setError(null);
    setPendingResume({ file, extension });
  }

  async function handleConfirmResumeUpload() {
    if (!pendingResume || isTyping) return;

    const { file, extension } = pendingResume;
    setPendingResume(null);
    setError(null);

    const optimisticUserId = createId();
    const optimisticUserMessage: ChatMessage = {
      id: optimisticUserId,
      sender: 'user',
      attachment: {
        name: file.name,
        size: file.size,
        extension,
      },
      timestamp: formatTime(new Date()),
    };

    setMessages((prev) => [...prev, optimisticUserMessage]);
    setTypingLabel('Reading resume...');
    setIsTyping(true);
    const phaseTimer = window.setTimeout(() => {
      setTypingLabel('Finding jobs...');
    }, 900);

    try {
      const formData = new FormData();
      formData.append('file', file);
      if (activeChatId) {
        formData.append('chatId', activeChatId);
      }

      const response = await authedFetch('/api/resume', {
        method: 'POST',
        body: formData,
      });

      const data = (await response.json().catch(() => null)) as ChatApiResponse | null;

      if (!response.ok || !data || !data.botMessage) {
        if (data?.totals && (data.chatId || activeChatId)) {
          const targetId = data.chatId ?? activeChatId!;
          setChats((prev) =>
            prev.map((c) => (c.id === targetId ? { ...c, totals: data.totals! } : c))
          );
        }
        const errorMessage =
          data?.error || `Resume analysis failed with status ${response.status}.`;
        throw new Error(errorMessage);
      }

      const savedChatId = data.chatId ?? activeChatId;
      if (savedChatId) {
        setActiveChatId(savedChatId);
      }

      if (data.chat) {
        const updatedChat = data.chat;
        setChats((prev) => {
          const filtered = prev.filter((c) => c.id !== updatedChat.id);
          return [updatedChat, ...filtered];
        });
      }

      const botMessage = dtoToMessage(data.botMessage);

      const reactionSentiment = mapRawSentiment(data.router?.sentiment);

      setMessages((prev) => {
        const replaced = data.userMessage
          ? prev.map((m) =>
              m.id === optimisticUserId ? dtoToMessage(data.userMessage!) : m
            )
          : prev;

        // Reflect next-message AI reaction sentiment on the previous bot reply immediately
        if (reactionSentiment) {
          for (let i = replaced.length - 1; i >= 0; i--) {
            if (replaced[i].sender === 'bot') {
              replaced[i] = {
                ...replaced[i],
                aiReactionSentiment: reactionSentiment,
              };
              break;
            }
          }
        }

        return [...replaced, botMessage];
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to analyse resume. Please try again.';
      setError(message);
    } finally {
      window.clearTimeout(phaseTimer);
      setIsTyping(false);
      setTypingLabel('Typing...');
    }
  }

  async function handleRefineSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isTyping) return;
    if (refineRole === 'Other' && !refineCustomRole.trim()) {
      setError('Please enter a short role name for Other.');
      return;
    }

    setError(null);
    setRefineOpenForMsgId(null);
    setTypingLabel('Finding jobs...');
    setIsTyping(true);

    try {
      const response = await authedFetch('/api/jobs/refine', {
        method: 'POST',
        body: JSON.stringify({
          ...(activeChatId ? { chatId: activeChatId } : {}),
          role: refineRole,
          ...(refineRole === 'Other' ? { customRole: refineCustomRole.trim() } : {}),
          location: refineLocation,
          workMode: refineWorkMode,
        }),
      });

      const data = (await response.json().catch(() => null)) as ChatApiResponse | null;

      if (!response.ok || !data || !data.botMessage) {
        throw new Error(data?.error || 'Could not refine job results.');
      }

      if (data.chatId) {
        setActiveChatId(data.chatId);
      }

      if (data.chat) {
        const updatedChat = data.chat;
        setChats((prev) => {
          const filtered = prev.filter((c) => c.id !== updatedChat.id);
          return [updatedChat, ...filtered];
        });
      }

      const appended: ChatMessage[] = [];
      if (data.userMessage) appended.push(dtoToMessage(data.userMessage));
      appended.push(dtoToMessage(data.botMessage));
      setMessages((prev) => [...prev, ...appended]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refine jobs.');
    } finally {
      setIsTyping(false);
      setTypingLabel('Typing...');
    }
  }

  // Loading auth state
  if (authLoading) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-[#D1D7DB] px-4">
        <div className="rounded-lg bg-white px-6 py-5 text-sm text-[#54656F] shadow-md">
          Loading Alumnx AI Labs Assistant…
        </div>
      </div>
    );
  }

  // Signed-out login screen
  if (!user) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-[#D1D7DB] px-4">
        <div className="w-full max-w-md overflow-hidden rounded-xl bg-white shadow-xl">
          <div className="flex items-center gap-3 bg-[#008069] px-6 py-5 text-white">
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15"
              aria-hidden="true"
            >
              <Bot className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight">
                Alumnx AI Labs Assistant
              </h1>
              <p className="text-xs text-emerald-100">
                Sign in to access your saved chats
              </p>
            </div>
          </div>

          <div className="space-y-4 px-6 py-6">
            <p className="text-sm leading-relaxed text-[#54656F]">
              Ask questions about Alumnx AI Labs programs, curriculum, fees, projects,
              and the FDE Talent Hunt. Your conversations are saved privately to your
              account.
            </p>

            {authError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn || !isFirebaseConfigured}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg bg-[#008069] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#006D59] focus:outline-none focus:ring-2 focus:ring-[#008069] focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{signingIn ? 'Signing in…' : 'Sign in with Google'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-full bg-[#D1D7DB] md:flex md:items-center md:justify-center md:p-4">
      <div className="relative flex h-full w-full overflow-hidden bg-[#EFEAE2] md:h-[calc(100dvh-2rem)] md:max-h-[920px] md:max-w-6xl md:rounded-lg md:shadow-xl">
        {/* Mobile sidebar backdrop */}
        {mobileSidebarOpen && (
          <div
            className="fixed inset-0 z-20 bg-black/40 md:hidden"
            onClick={() => setMobileSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* WhatsApp-style chat list sidebar */}
        <aside
          className={`fixed inset-y-0 left-0 z-30 flex w-72 flex-col border-r border-black/10 bg-white transition-transform duration-200 md:static md:w-80 md:translate-x-0 ${
            mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {/* Sidebar user & actions header */}
          <div className="flex shrink-0 items-center justify-between gap-2 bg-[#F0F2F5] px-3 py-3 border-b border-black/10">
            <div className="flex min-w-0 items-center gap-2.5">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName ?? 'User'}
                  className="h-9 w-9 shrink-0 rounded-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#008069] text-sm font-semibold text-white">
                  {(user.displayName ?? user.email ?? 'U').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[#111B21]">
                  {user.displayName || 'User'}
                </p>
                {user.email && (
                  <p className="truncate text-[11px] text-[#667781]">{user.email}</p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleNewChat}
                title="New chat"
                aria-label="New chat"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#54656F] transition-colors hover:bg-black/10 focus:outline-none focus:ring-2 focus:ring-[#008069]"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#54656F] transition-colors hover:bg-black/10 focus:outline-none focus:ring-2 focus:ring-[#008069]"
              >
                <LogOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(false)}
                aria-label="Close chat list"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#54656F] hover:bg-black/10 md:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Chat list */}
          <div className="flex-1 overflow-y-auto divide-y divide-black/5">
            {chatsLoading ? (
              <div className="px-4 py-6 text-center text-xs text-[#667781]">
                Loading chats…
              </div>
            ) : chats.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#667781]">
                No saved chats yet. Start typing or click New chat.
              </div>
            ) : (
              chats.map((chat) => {
                const isActive = chat.id === activeChatId;
                return (
                  <div
                    key={chat.id}
                    className={`group flex items-center gap-2 px-3 py-3 transition-colors ${
                      isActive ? 'bg-[#F0F2F5]' : 'hover:bg-[#F5F6F6]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelectChat(chat.id)}
                      className="min-w-0 flex-1 text-left focus:outline-none"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-sm font-medium text-[#111B21]">
                          {chat.title}
                        </p>
                        <span className="shrink-0 text-[11px] text-[#667781]">
                          {formatChatListTime(chat.updatedAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[#667781]">
                        {chat.lastMessagePreview || 'No messages yet'}
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteChat(chat.id)}
                      title="Delete chat"
                      aria-label={`Delete chat ${chat.title}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#8696A0] transition-colors hover:bg-red-50 hover:text-red-600 focus:outline-none focus:ring-2 focus:ring-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Main chat pane */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#EFEAE2]">
          {/* WhatsApp-style green header */}
          <header className="flex shrink-0 items-center gap-3 bg-[#008069] px-3 py-3 text-white shadow-sm sm:px-4">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open chat list"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/40 md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/15"
              aria-hidden="true"
            >
              <Bot className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-semibold leading-tight sm:text-lg">
                Alumnx AI Labs Assistant
              </h1>
              {isTyping ? (
                <p className="text-xs leading-tight text-emerald-100">
                  {typingLabel.toLowerCase()}
                </p>
              ) : activeChat ? (
                <p className="truncate text-xs leading-tight text-emerald-100">
                  {activeChat.title}
                </p>
              ) : null}
            </div>
          </header>

          {/* Conversation token & cost total bar */}
          {conversationTotals.queryCount > 0 && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-black/10 bg-[#E7F3EE] px-4 py-1.5 text-[11px] text-[#3B4A54]">
              <span className="font-medium text-[#006D59]">Conversation total</span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                <span>In: {conversationTotals.inputTokens.toLocaleString()}</span>
                <span>Out: {conversationTotals.outputTokens.toLocaleString()}</span>
                <span>Think: {conversationTotals.thinkingTokens.toLocaleString()}</span>
                <span className="font-semibold text-[#111B21]">
                  Est. cost: {formatCost(conversationTotals.estimatedCostUsd)}
                </span>
              </div>
            </div>
          )}

          {/* Chat messages area */}
          <main
            className="chat-wallpaper flex-1 overflow-y-auto px-3 py-4 sm:px-6"
            aria-live="polite"
          >
            {messagesLoading ? (
              <div className="flex h-full items-center justify-center">
                <div className="rounded-lg bg-white/90 px-4 py-2 text-xs text-[#54656F] shadow-xs">
                  Loading messages…
                </div>
              </div>
            ) : messages.length === 0 && !isTyping ? (
              <div className="flex h-full items-center justify-center">
                <div className="max-w-sm rounded-lg bg-[#FFF8C5]/90 px-4 py-2.5 text-center text-xs text-[#54656F] shadow-xs sm:text-sm">
                  Ask about Alumnx AI Labs programs, curriculum, fees, projects, or attach a{' '}
                  <span className="font-medium">.pdf</span> /{' '}
                  <span className="font-medium">.docx</span> file (up to 4 MB).
                </div>
              </div>
            ) : (
              <div className="mx-auto flex max-w-3xl flex-col gap-2.5">
                {messages.map((msg) => {
                  const isUser = msg.sender === 'user';
                  const hasSources =
                    !isUser && Array.isArray(msg.sources) && msg.sources.length > 0;
                  const isSourcesOpen = Boolean(openSources[msg.id]);

                  return (
                    <div
                      key={msg.id}
                      className={`flex w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`relative max-w-[85%] rounded-lg px-3 py-2 text-[#111B21] shadow-xs sm:max-w-[75%] ${
                          isUser
                            ? 'rounded-tr-none bg-[#D9FDD3]'
                            : 'rounded-tl-none bg-white'
                        }`}
                      >
                        {msg.attachment && (
                          <div className="flex items-center gap-2.5 rounded-md bg-black/5 px-2.5 py-2">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#008069] text-white">
                              <FileText className="h-5 w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="break-all text-sm font-medium leading-snug text-[#111B21]">
                                {msg.attachment.name}
                              </p>
                              <p className="text-[11px] uppercase text-[#667781]">
                                {msg.attachment.extension.slice(1)} &middot;{' '}
                                {formatFileSize(msg.attachment.size)}
                              </p>
                            </div>
                          </div>
                        )}

                        {msg.text && (
                          <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">
                            {msg.text}
                          </p>
                        )}

                        {msg.resumeSummary && (
                          <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                            <span className="rounded-full bg-[#E7F3EE] px-2 py-0.5 font-medium text-[#006D59]">
                              {msg.resumeSummary.skillsCount} verified skills
                            </span>
                            <span className="rounded-full bg-[#F0F2F5] px-2 py-0.5 text-[#3B4A54] capitalize">
                              {msg.resumeSummary.experienceLevel} ({msg.resumeSummary.experienceYears} yrs)
                            </span>
                            <span className="rounded-full bg-[#F0F2F5] px-2 py-0.5 text-[#3B4A54]">
                              {msg.resumeSummary.projectsCount} projects
                            </span>
                          </div>
                        )}

                        {msg.jobRecommendations && msg.jobRecommendations.length > 0 && (
                          <div className="mt-2.5 space-y-2.5">
                            {msg.jobRecommendations.map((job, idx) => (
                              <div
                                key={`${msg.id}-job-${idx}`}
                                className="rounded-lg border border-black/10 bg-[#F7F8FA] p-3 text-xs text-[#111B21]"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 font-semibold text-sm text-[#111B21]">
                                      <Briefcase className="h-3.5 w-3.5 shrink-0 text-[#008069]" />
                                      <span className="break-words">{job.title}</span>
                                    </div>
                                    <p className="mt-0.5 text-[#54656F]">
                                      {job.company || 'Company'} · {job.experienceText} ·{' '}
                                      {job.location}
                                      {job.workMode && job.workMode !== 'unknown'
                                        ? ` · ${job.workMode[0].toUpperCase()}${job.workMode.slice(1)}`
                                        : ''}
                                    </p>
                                  </div>
                                  <span
                                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                      job.score === null
                                        ? 'bg-slate-100 text-slate-700'
                                        : job.score >= 70
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : job.score >= 50
                                            ? 'bg-amber-100 text-amber-800'
                                            : 'bg-rose-100 text-rose-800'
                                    }`}
                                  >
                                    {job.score === null ? 'Not scored' : `${job.score}% match`}
                                  </span>
                                </div>

                                {job.matchedSkills.length > 0 && (
                                  <div className="mt-2 space-y-1">
                                    <p className="font-medium text-[#006D59]">
                                      Matched skills (resume proof):
                                    </p>
                                    <ul className="space-y-1">
                                      {job.matchedSkills.map((m, mIdx) => (
                                        <li
                                          key={`${msg.id}-job-${idx}-m-${mIdx}`}
                                          className="rounded bg-white px-2 py-1 border border-black/5"
                                        >
                                          <span className="font-semibold text-[#111B21]">
                                            {m.skill}:
                                          </span>{' '}
                                          <span className="italic text-[#54656F]">
                                            &ldquo;{m.proofLine}&rdquo;
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {job.missingSkills.length > 0 && (
                                  <div className="mt-2">
                                    <p className="font-medium text-[#54656F]">Missing skills:</p>
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {job.missingSkills.map((ms, msIdx) => (
                                        <span
                                          key={`${msg.id}-job-${idx}-ms-${msIdx}`}
                                          className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700 border border-rose-200/70"
                                        >
                                          {ms}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {job.score !== null &&
                                  job.score >= 50 &&
                                  job.highlights.length > 0 && (
                                  <div className="mt-2">
                                    <p className="font-medium text-[#3B4A54]">
                                      What to highlight (
                                      {job.highlightType === 'experience'
                                        ? 'Experience'
                                        : 'Projects'}
                                      ):
                                    </p>
                                    <ul className="mt-0.5 list-disc pl-4 text-[#54656F]">
                                      {job.highlights.map((h, hIdx) => (
                                        <li key={`${msg.id}-job-${idx}-h-${hIdx}`}>{h}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {job.applyUrl && (
                                  <div className="mt-2.5">
                                    <a
                                      href={job.applyUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-md bg-[#008069] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#006D59]"
                                    >
                                      <span>Apply on Alumnx</span>
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.upskilling && (
                          <div className="mt-2.5 rounded-lg border border-amber-300/80 bg-amber-50 p-3 text-xs text-amber-950">
                            <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                              <GraduationCap className="h-4 w-4 shrink-0" />
                              <span>
                                {msg.upskilling.courseName
                                  ? `Upskilling Suggestion: ${msg.upskilling.courseName}`
                                  : 'Upskilling Suggestion'}
                              </span>
                            </div>
                            <p className="mt-1 text-amber-900/90">{msg.upskilling.reason}</p>
                            <p className="mt-1 text-amber-950">
                              {msg.upskilling.details}
                              {msg.upskilling.page !== null && (
                                <span className="font-medium text-amber-800">
                                  {' '}
                                  (Page {msg.upskilling.page})
                                </span>
                              )}
                            </p>
                            {msg.upskilling.suggestedProjects &&
                              msg.upskilling.suggestedProjects.length > 0 && (
                                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-amber-950">
                                  {msg.upskilling.suggestedProjects.map((proj, pIdx) => (
                                    <li key={`${msg.id}-upskill-proj-${pIdx}`}>{proj}</li>
                                  ))}
                                </ul>
                              )}
                          </div>
                        )}

                        {!isUser &&
                          (msg.intent === 'resume_job_match' ||
                            msg.intent === 'job_refine' ||
                            Boolean(msg.resumeSummary) ||
                            (msg.jobRecommendations &&
                              msg.jobRecommendations.length > 0)) && (
                            <div className="mt-2.5 border-t border-black/10 pt-2">
                              {refineOpenForMsgId !== msg.id ? (
                                <button
                                  type="button"
                                  onClick={() => setRefineOpenForMsgId(msg.id)}
                                  disabled={isTyping}
                                  className="text-xs font-medium text-[#008069] hover:underline disabled:opacity-50"
                                >
                                  {msg.intent === 'job_refine' &&
                                  (!msg.jobRecommendations ||
                                    msg.jobRecommendations.length === 0)
                                    ? 'Change an answer'
                                    : "Not what you're looking for?"}
                                </button>
                              ) : (
                                <form
                                  onSubmit={handleRefineSubmit}
                                  className="space-y-2.5 rounded-lg border border-black/10 bg-[#F7F8FA] p-3 text-xs"
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="font-semibold text-[#111B21]">
                                      Refine job search (3 quick taps)
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setRefineOpenForMsgId(null)}
                                      className="text-[#667781] hover:text-[#111B21]"
                                      aria-label="Close refine form"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </div>

                                  <div>
                                    <p className="mb-1 font-medium text-[#3B4A54]">
                                      1. Role
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {ROLE_OPTIONS.map((opt) => (
                                        <button
                                          key={opt}
                                          type="button"
                                          onClick={() => setRefineRole(opt)}
                                          className={`rounded-full border px-2.5 py-1 text-[11px] leading-snug sm:text-xs transition-colors ${
                                            refineRole === opt
                                              ? 'border-[#008069] bg-[#008069] font-medium text-white'
                                              : 'border-black/15 bg-white text-[#3B4A54] hover:bg-black/5'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      ))}
                                    </div>
                                    {refineRole === 'Other' && (
                                      <input
                                        type="text"
                                        value={refineCustomRole}
                                        onChange={(e) =>
                                          setRefineCustomRole(e.target.value)
                                        }
                                        maxLength={50}
                                        placeholder="e.g., DevOps, Product Manager, Mobile"
                                        className="mt-1.5 w-full rounded-md border border-black/15 bg-white px-2.5 py-1.5 text-xs text-[#111B21] outline-none focus:border-[#008069]"
                                      />
                                    )}
                                  </div>

                                  <div>
                                    <p className="mb-1 font-medium text-[#3B4A54]">
                                      2. Location
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {LOCATION_OPTIONS.map((opt) => (
                                        <button
                                          key={opt}
                                          type="button"
                                          onClick={() => setRefineLocation(opt)}
                                          className={`rounded-full border px-2.5 py-1 text-[11px] leading-snug sm:text-xs transition-colors ${
                                            refineLocation === opt
                                              ? 'border-[#008069] bg-[#008069] font-medium text-white'
                                              : 'border-black/15 bg-white text-[#3B4A54] hover:bg-black/5'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      ))}
                                    </div>
                                  </div>

                                  <div>
                                    <p className="mb-1 font-medium text-[#3B4A54]">
                                      3. Work mode
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {WORK_MODE_OPTIONS.map((opt) => (
                                        <button
                                          key={opt}
                                          type="button"
                                          onClick={() => setRefineWorkMode(opt)}
                                          className={`rounded-full border px-2.5 py-1 transition-colors ${
                                            refineWorkMode === opt
                                              ? 'border-[#008069] bg-[#008069] font-medium text-white'
                                              : 'border-black/15 bg-white text-[#3B4A54] hover:bg-black/5'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      ))}
                                    </div>
                                  </div>

                                  <div className="flex justify-end gap-2 pt-1">
                                    <button
                                      type="button"
                                      onClick={() => setRefineOpenForMsgId(null)}
                                      className="rounded-md border border-black/15 bg-white px-2.5 py-1 text-xs font-medium text-[#3B4A54] hover:bg-black/5"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={
                                        isTyping ||
                                        (refineRole === 'Other' &&
                                          !refineCustomRole.trim())
                                      }
                                      className="rounded-md bg-[#008069] px-3 py-1 text-xs font-medium text-white hover:bg-[#006D59] disabled:opacity-50"
                                    >
                                      Find matching jobs
                                    </button>
                                  </div>
                                </form>
                              )}
                            </div>
                          )}

                        <div className="mt-1 flex items-center justify-between gap-3">
                          {hasSources ? (
                            <button
                              type="button"
                              onClick={() => toggleSources(msg.id)}
                              aria-expanded={isSourcesOpen}
                              className="inline-flex items-center gap-1 rounded bg-[#E7F3EE] px-2 py-0.5 text-[11px] font-medium text-[#006D59] transition-colors hover:bg-[#D5EBE2] focus:outline-none focus:ring-2 focus:ring-[#008069]/40"
                            >
                              <BookOpen className="h-3 w-3" />
                              <span>
                                Source{msg.sources!.length > 1 ? ` (${msg.sources!.length})` : ''}
                              </span>
                              {isSourcesOpen ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                          ) : (
                            <span />
                          )}

                          <span className="text-[11px] leading-none text-[#667781] select-none">
                            {msg.timestamp}
                          </span>
                        </div>

                        {hasSources && isSourcesOpen && (
                          <div className="mt-2 space-y-1.5 border-t border-black/10 pt-2">
                            {msg.sources!.map((src, idx) => (
                              <div
                                key={`${msg.id}-src-${idx}`}
                                className="rounded-md bg-[#F7F8FA] px-2.5 py-2 text-xs text-[#3B4A54]"
                              >
                                <div className="mb-0.5 font-semibold text-[#006D59]">
                                  Page {src.page}
                                </div>
                                <blockquote className="border-l-2 border-[#008069]/40 pl-2 italic text-[#54656F]">
                                  &ldquo;{src.quote}&rdquo;
                                </blockquote>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {!isUser && activeChatId && (
                        <div className="mt-1.5 flex max-w-[85%] flex-wrap items-center gap-1.5 px-1 text-[11px] sm:max-w-[75%]">
                          {(
                            [
                              { value: 'happy', label: 'Happy' },
                              { value: 'neutral', label: 'Neutral' },
                              { value: 'not_happy', label: 'Not happy' },
                            ] as const
                          ).map((opt) => {
                            const selected = msg.humanFeedback === opt.value;
                            return (
                              <button
                                key={`${msg.id}-fb-${opt.value}`}
                                type="button"
                                onClick={() => void handleFeedback(msg.id, opt.value)}
                                aria-pressed={selected}
                                className={`rounded-full border px-2 py-0.5 transition-colors ${
                                  selected
                                    ? 'border-[#008069] bg-[#008069] font-medium text-white'
                                    : 'border-black/15 bg-white/80 text-[#3B4A54] hover:bg-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                          {(() => {
                            const s = resolveSentimentDisplay(msg);
                            return (
                              <span className="ml-1 text-[11px] text-[#667781]">
                                {s.value === 'not_evaluated'
                                  ? 'Not evaluated'
                                  : `${s.label} · ${s.source}`}
                              </span>
                            );
                          })()}
                        </div>
                      )}

                      {!isUser && (msg.stages?.length || msg.usage) && (
                        <div className="mt-1 max-w-[85%] space-y-0.5 px-1 text-[11px] text-[#54656F] tabular-nums sm:max-w-[75%]">
                          {msg.stages && msg.stages.length > 0 && (
                            <div className="flex flex-col gap-0.5">
                              {msg.stages.map((st, idx) => (
                                <div key={`${msg.id}-stage-${st.stage}-${idx}`}>
                                  <span className="font-medium">{st.stage}</span>
                                  {' · '}in {st.inputTokens.toLocaleString()}
                                  {' · '}out {st.outputTokens.toLocaleString()}
                                  {' · '}think {st.thinkingTokens.toLocaleString()}
                                  {' · '}
                                  {formatCost(st.estimatedCostUsd)}
                                </div>
                              ))}
                            </div>
                          )}
                          {msg.usage && (
                            <div className="font-medium text-[#3B4A54]">
                              <span>query total</span>
                              {' · '}in {msg.usage.inputTokens.toLocaleString()}
                              {' · '}out {msg.usage.outputTokens.toLocaleString()}
                              {' · '}think {msg.usage.thinkingTokens.toLocaleString()}
                              {' · '}
                              {formatCost(msg.usage.estimatedCostUsd)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {isTyping && (
                  <div className="flex w-full justify-start">
                    <div
                      className="flex items-center gap-2 rounded-lg rounded-tl-none bg-white px-4 py-3 shadow-xs"
                      role="status"
                      aria-label={typingLabel}
                    >
                      <div className="flex items-center gap-1">
                        <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                        <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                        <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                      </div>
                      <span className="text-xs font-medium text-[#54656F]">
                        {typingLabel}
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </main>

          {/* Resume privacy notice & upload confirmation */}
          {pendingResume && (
            <div className="shrink-0 border-t border-emerald-200 bg-[#E7F3EE] px-4 py-2.5 text-xs text-[#111B21]">
              <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#008069]" />
                  <div className="min-w-0">
                    <p className="font-medium text-[#006D59] break-all">
                      Ready to analyse: {pendingResume.file.name} (
                      {formatFileSize(pendingResume.file.size)})
                    </p>
                    <p className="text-[#3B4A54]">
                      Privacy notice: Email, phone, and address are removed before
                      analysis. Only your skills, experience level, and projects are
                      saved — never the file or full resume text.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingResume(null)}
                    className="rounded-md border border-black/15 bg-white px-2.5 py-1.5 text-xs font-medium text-[#3B4A54] hover:bg-black/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmResumeUpload()}
                    disabled={isTyping}
                    className="rounded-md bg-[#008069] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#006D59] disabled:opacity-60"
                  >
                    Upload &amp; Find Jobs
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Error banner */}
          {error && (
            <div
              role="alert"
              className="flex shrink-0 items-center justify-between gap-3 border-t border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
                <span className="break-words">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="rounded p-1 text-red-600 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
                aria-label="Dismiss error"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Composer footer */}
          <footer className="shrink-0 border-t border-black/5 bg-[#F0F2F5] px-2 py-2.5 sm:px-4">
            <form
              onSubmit={handleSubmit}
              className="mx-auto flex max-w-3xl items-center gap-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={handleFileChange}
                className="hidden"
                aria-hidden="true"
              />

              <button
                type="button"
                onClick={handleAttachClick}
                title="Attach .pdf or .docx (max 4 MB)"
                aria-label="Attach .pdf or .docx file"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656F] transition-colors hover:bg-black/5 focus:outline-none focus:ring-2 focus:ring-[#008069]"
              >
                <Paperclip className="h-5 w-5" />
              </button>

              <input
                ref={textInputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Type a message"
                aria-label="Type a message"
                className="h-10 min-w-0 flex-1 rounded-full bg-white px-4 text-[15px] text-[#111B21] placeholder-[#667781] shadow-xs outline-none focus:ring-2 focus:ring-[#008069]/40"
              />

              <button
                type="submit"
                disabled={!input.trim() || isTyping}
                aria-label="Send message"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white transition-colors hover:bg-[#006D59] focus:outline-none focus:ring-2 focus:ring-[#008069] focus:ring-offset-1 disabled:cursor-not-allowed disabled:bg-[#8696A0]/50"
              >
                <SendHorizontal className="h-5 w-5" />
              </button>
            </form>
          </footer>
        </div>
      </div>
    </div>
  );
}
