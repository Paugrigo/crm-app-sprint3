import type { Metadata } from "next";
import { Suspense } from "react";
import { ConversationList, NewChatButton } from "@/components/chat";
import { PageHeader } from "@/components/page-header";
import { loadingText, pageMainNarrow } from "@/components/ui";

export const metadata: Metadata = {
  title: "Assistant · Meeting log",
};

export default function ChatsPage() {
  return (
    <main className={pageMainNarrow}>
      <PageHeader
        kicker="AI assistant"
        title="Ask your meetings"
        description="Chat with an assistant that answers from your own meeting notes and links to the meetings it used."
        actions={<NewChatButton />}
      />
      <Suspense fallback={<p className={loadingText}>Loading chats…</p>}>
        <ConversationList />
      </Suspense>
    </main>
  );
}
