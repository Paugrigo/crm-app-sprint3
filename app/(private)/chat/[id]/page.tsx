import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ChatTitle, ChatView, NewChatButton } from "@/components/chat";
import { PageHeader } from "@/components/page-header";
import { buttonSecondary, loadingText, pageMainNarrow } from "@/components/ui";

export const metadata: Metadata = {
  title: "Assistant · Meeting log",
};

export default function ChatPage({ params }: PageProps<"/chat/[id]">) {
  return (
    <main className={pageMainNarrow}>
      <nav className="mb-4">
        <Link
          href="/chat"
          className="font-mono text-xs uppercase tracking-wider text-muted hover:text-accent-fg"
        >
          ← All chats
        </Link>
      </nav>
      {/* Chat IDs are only known at runtime, so params are read inside Suspense. */}
      <Suspense fallback={<p className={loadingText}>Loading chat…</p>}>
        {params.then(({ id }) => (
          <>
            <PageHeader
              kicker="AI assistant"
              title={<ChatTitle id={id} />}
              actions={<NewChatButton className={buttonSecondary} />}
            />
            <ChatView id={id} />
          </>
        ))}
      </Suspense>
    </main>
  );
}
