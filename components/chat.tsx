"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { browser } from "react-dom";
import { MAX_QUESTION_LENGTH, messageText, type ChatMessage } from "@/lib/ai/messages";
import { formatCost, formatModelName } from "@/lib/ai/models";
import {
  conversationChanged,
  deleteConversation,
  useConversation,
  useConversations,
} from "@/lib/chat";
import { toDateValue } from "@/lib/meeting-filters";
import { describeError } from "@/lib/remote-store";
import { ChatMarkdown } from "./chat-markdown";
import { DeleteButton } from "./delete-button";
import {
  buttonPrimary,
  buttonSecondary,
  emptyState,
  errorBox,
  input,
  label,
  panel,
} from "./ui";

const SUGGESTIONS = [
  "What did I discuss in my most recent meeting?",
  "Who have I met most this year?",
  "Summarize open action items from last month",
  "When did I last meet someone about pricing?",
];

/** Opens a new, empty chat. Its ID is made up here; the server saves it with the first question. */
export function NewChatButton({ className = buttonPrimary }: { className?: string }) {
  const router = useRouter();
  return (
    <button type="button" className={className} onClick={() => router.push(`/chat/${crypto.randomUUID()}`)}>
      New chat
    </button>
  );
}

/** The signed-in user's saved chats, with delete buttons. Render inside <Suspense>. */
export function ConversationList() {
  use(browser("Chats are loaded from Supabase in the browser."));
  const conversations = useConversations();
  const [error, setError] = useState<string | null>(null);

  async function remove(id: string) {
    setError(null);
    try {
      await deleteConversation(id);
    } catch (e) {
      setError(describeError(e));
    }
  }

  if (conversations.length === 0) {
    return (
      <div className={emptyState}>
        <p className="text-sm text-fg">No chats yet.</p>
        <p className="mt-1 text-sm text-muted">
          Ask about your meetings: what was decided, who said what, or when you last met someone.
        </p>
        <NewChatButton className={`${buttonPrimary} mt-4`} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className={errorBox}>
          {error}
        </p>
      )}
      <ul className={`${panel} divide-y divide-line`}>
        {conversations.map((conversation) => (
          <li key={conversation.id} className="relative flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2">
            <Link
              href={`/chat/${conversation.id}`}
              className="min-w-0 flex-1 truncate text-sm text-fg after:absolute after:inset-0 focus:outline-none focus-visible:underline"
            >
              {conversation.title}
            </Link>
            <time dateTime={conversation.updatedAt} className="shrink-0 font-mono text-[11px] text-faint">
              {new Date(conversation.updatedAt).toLocaleDateString()}
            </time>
            <DeleteButton
              label={`Delete chat "${conversation.title}"`}
              title="Delete chat"
              confirmMessage={`Delete the chat "${conversation.title}"? This can't be undone.`}
              onConfirm={() => void remove(conversation.id)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The chat's title for the page header: its first question, or "New chat". */
export function ChatTitle({ id }: { id: string }) {
  use(browser("Chats are loaded from Supabase in the browser."));
  const conversation = useConversation(id);
  return <>{conversation?.title ?? "New chat"}</>;
}

/** One conversation: its saved messages and a box to ask the next question. Render inside <Suspense>. */
export function ChatView({ id }: { id: string }) {
  use(browser("Chats are loaded from Supabase in the browser."));
  const conversation = useConversation(id);
  // Keyed by ID so another chat starts with fresh state. The saved messages are only the
  // starting point; useChat keeps the live conversation, including the reply being streamed.
  return <ChatSession key={id} id={id} initialMessages={conversation?.messages ?? []} />;
}

/** The server's message for a failed request (it answers { error }), or a general one. */
function errorMessage(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // Not JSON: a network error or a message from the stream.
  }
  if (/failed to fetch|network/i.test(error.message)) {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  return error.message || "The assistant couldn't answer just now. Try again in a moment.";
}

function ChatSession({ id, initialMessages }: { id: string; initialMessages: ChatMessage[] }) {
  const [transport] = useState(
    () =>
      new DefaultChatTransport<ChatMessage>({
        api: "/api/chat",
        // The server loads the earlier messages itself; send only the new question, plus the
        // visitor's local date so "last week" means their week.
        prepareSendMessagesRequest: ({ id, messages }) => ({
          body: { id, message: messages.at(-1), today: toDateValue(new Date()) },
        }),
      }),
  );
  const { messages, sendMessage, status, error, stop, clearError } = useChat<ChatMessage>({
    id,
    messages: initialMessages,
    transport,
    // The server has saved the question and the reply: refresh the chat list and stored copy.
    onFinish: () => void conversationChanged(),
    onError: () => void conversationChanged(),
  });
  const [draft, setDraft] = useState("");
  const busy = status === "submitted" || status === "streaming";
  const bottom = useRef<HTMLDivElement>(null);

  // Keep the newest text in view while the reply streams in.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, status]);

  function ask(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    clearError();
    void sendMessage({ text: question });
    setDraft("");
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    ask(draft);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter adds a line.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      ask(draft);
    }
  }

  const tooLong = draft.trim().length > MAX_QUESTION_LENGTH;

  return (
    <div className="flex flex-col gap-4">
      {messages.length === 0 ? (
        <div className={emptyState}>
          <p className="text-sm text-fg">Ask anything about your meetings.</p>
          <p className="mt-1 text-sm text-muted">
            The assistant searches your own meeting notes and links to the meetings it used.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type="button" className={buttonSecondary} onClick={() => ask(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ol className="space-y-4" aria-label="Messages">
          {messages.map((message) => (
            <li key={message.id}>
              <Message message={message} />
            </li>
          ))}
        </ol>
      )}

      {status === "submitted" && (
        <p className="font-mono text-xs uppercase tracking-wider text-faint" aria-live="polite">
          Thinking…
        </p>
      )}
      {error && (
        <p role="alert" className={errorBox}>
          {errorMessage(error)}
        </p>
      )}

      <form onSubmit={handleSubmit} className="sticky bottom-0 bg-bg pb-4 pt-2">
        <label htmlFor="chat-question" className="sr-only">
          Your question
        </label>
        <textarea
          id="chat-question"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder="Ask about your meetings… (Enter to send, Shift+Enter for a new line)"
          className={`${input} resize-y`}
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className={`font-mono text-[11px] ${tooLong ? "text-danger" : "text-faint"}`}>
            {tooLong
              ? `Too long: ${draft.trim().length.toLocaleString()} / ${MAX_QUESTION_LENGTH.toLocaleString()} characters`
              : "Answers come from your own meetings only."}
          </p>
          {busy ? (
            <button type="button" className={buttonSecondary} onClick={() => void stop()}>
              Stop
            </button>
          ) : (
            <button type="submit" className={buttonPrimary} disabled={!draft.trim() || tooLong}>
              Send
            </button>
          )}
        </div>
      </form>
      <div ref={bottom} />
    </div>
  );
}

function Message({ message }: { message: ChatMessage }) {
  if (message.role === "user") {
    return (
      <div className="ml-auto max-w-[85%] rounded-md border border-line-strong bg-surface-2 px-4 py-2.5 text-sm whitespace-pre-wrap text-fg">
        {messageText(message)}
      </div>
    );
  }

  const meta = message.metadata;
  return (
    <div className={`${panel} px-4 py-3`}>
      <p className={`${label} mb-2`}>Assistant</p>
      <div className="space-y-2">
        {message.parts.map((part, i) => {
          if (part.type === "text") return <ChatMarkdown key={i} text={part.text} />;
          if (part.type.startsWith("tool-")) return <ToolStep key={i} part={part as ToolPart} />;
          return null;
        })}
      </div>
      {meta?.model && (
        <p className="mt-3 border-t border-line pt-2 font-mono text-[11px] text-faint">
          <span title={meta.model}>{formatModelName(meta.model)}</span>
          {meta.totalTokens !== undefined && <> · {meta.totalTokens.toLocaleString()} tokens</>}
          {meta.costUsd !== undefined && <> · {formatCost(meta.costUsd)}</>}
        </p>
      )}
    </div>
  );
}

type ToolPart = {
  type: string;
  state: "input-streaming" | "input-available" | "output-available" | "output-error" | string;
  input?: Record<string, unknown>;
  output?: unknown;
};

/** One line per tool call: what the assistant looked up, and how much it found. */
function ToolStep({ part }: { part: ToolPart }) {
  const name = part.type.slice("tool-".length);
  const input = part.input ?? {};
  const action =
    name === "search_notes"
      ? `Searched notes for “${String(input.query ?? "")}”`
      : name === "find_meetings"
        ? "Looked up meetings by filter"
        : name === "get_meeting"
          ? "Read a meeting in full"
          : name === "list_tags_and_people"
            ? "Checked tags and people"
            : `Used ${name}`;

  let outcome = "…";
  if (part.state === "output-error") outcome = "failed";
  else if (part.state === "output-available") {
    const output = part.output as { results?: unknown[]; total?: number; found?: boolean } | undefined;
    if (Array.isArray(output?.results)) outcome = `${output.results.length} passages`;
    else if (typeof output?.total === "number") outcome = `${output.total} meetings`;
    else if (output?.found === false) outcome = "not found";
    else outcome = "done";
  }

  return (
    <p className="flex items-center gap-2 font-mono text-[11px] text-muted">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
      <span className="min-w-0 truncate">{action}</span>
      <span className="shrink-0 text-faint">· {outcome}</span>
    </p>
  );
}
