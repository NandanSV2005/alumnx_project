import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { AlertCircle, Bot, FileText, Paperclip, SendHorizontal, X } from 'lucide-react';
import type { ChatMessage } from './types/chat';

const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB
const ALLOWED_EXTENSIONS = ['.pdf', '.docx'] as const;

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isTyping) return;

    setError(null);
    setInput('');

    const userMessage: ChatMessage = {
      id: createId(),
      sender: 'user',
      text: trimmed,
      timestamp: formatTime(new Date()),
    };

    setMessages((prev) => [...prev, userMessage]);
    setIsTyping(true);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: trimmed }),
      });

      const data = (await response.json().catch(() => null)) as
        | { reply?: string; error?: string }
        | null;

      if (!response.ok || !data || typeof data.reply !== 'string') {
        const errorMessage =
          data?.error || `Request failed with status ${response.status}.`;
        throw new Error(errorMessage);
      }

      const botMessage: ChatMessage = {
        id: createId(),
        sender: 'bot',
        text: data.reply,
        timestamp: formatTime(new Date()),
      };

      setMessages((prev) => [...prev, botMessage]);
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
    // Reset so selecting the same file again triggers onChange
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
    const attachmentMessage: ChatMessage = {
      id: createId(),
      sender: 'user',
      attachment: {
        name: file.name,
        size: file.size,
        extension,
      },
      timestamp: formatTime(new Date()),
    };

    setMessages((prev) => [...prev, attachmentMessage]);
  }

  return (
    <div className="h-[100dvh] w-full bg-[#D1D7DB] md:flex md:items-center md:justify-center md:p-4">
      <div className="flex h-full w-full flex-col overflow-hidden bg-[#EFEAE2] md:h-[calc(100dvh-2rem)] md:max-h-[920px] md:max-w-4xl md:rounded-lg md:shadow-xl">
        {/* WhatsApp-style green header */}
        <header className="flex shrink-0 items-center gap-3 bg-[#008069] px-4 py-3 text-white shadow-sm">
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
            {isTyping && (
              <p className="text-xs leading-tight text-emerald-100">typing...</p>
            )}
          </div>
        </header>

        {/* Chat messages area */}
        <main
          className="chat-wallpaper flex-1 overflow-y-auto px-3 py-4 sm:px-6"
          aria-live="polite"
        >
          {messages.length === 0 && !isTyping ? (
            <div className="flex h-full items-center justify-center">
              <div className="max-w-sm rounded-lg bg-[#FFF8C5]/90 px-4 py-2.5 text-center text-xs text-[#54656F] shadow-xs sm:text-sm">
                Send a message or attach a <span className="font-medium">.pdf</span> or{' '}
                <span className="font-medium">.docx</span> file (up to 4 MB) to begin.
              </div>
            </div>
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-2">
              {messages.map((msg) => {
                const isUser = msg.sender === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex w-full ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`relative max-w-[85%] rounded-lg px-3 py-2 text-[#111B21] shadow-xs sm:max-w-[72%] ${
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

                      <div className="mt-1 text-right text-[11px] leading-none text-[#667781] select-none">
                        {msg.timestamp}
                      </div>
                    </div>
                  </div>
                );
              })}

              {isTyping && (
                <div className="flex w-full justify-start">
                  <div
                    className="flex items-center gap-1 rounded-lg rounded-tl-none bg-white px-4 py-3 shadow-xs"
                    role="status"
                    aria-label="Assistant is typing"
                  >
                    <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                    <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                    <span className="typing-dot h-2 w-2 rounded-full bg-[#8696A0]" />
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </main>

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
  );
}
