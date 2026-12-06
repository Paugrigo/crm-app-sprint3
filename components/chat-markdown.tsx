import Link from "next/link";
import type { ReactNode } from "react";
import { textLink } from "./ui";

// The small Markdown subset the assistant is asked to write (see the system prompt in
// app/api/chat/route.ts): paragraphs, "- " and "1. " lists, **bold**, `code`, and links to
// meetings. Rendered as React elements, never as HTML, so a reply can't inject markup. Only
// links to /meetings/<id> become links; any other link shows as its text.

const MEETING_LINK = /^\/meetings\/[0-9a-f-]{36}$/i;
// **bold**, `code`, or [text](href).
const INLINE = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const key = `${keyPrefix}-${index}`;
    const [, bold, code, linkText, href] = match;
    if (bold !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-fg">
          {bold}
        </strong>,
      );
    } else if (code !== undefined) {
      nodes.push(
        <code key={key} className="rounded-sm bg-surface-2 px-1 font-mono text-[0.85em]">
          {code}
        </code>,
      );
    } else if (MEETING_LINK.test(href)) {
      nodes.push(
        <Link key={key} href={href} className={textLink}>
          {linkText}
        </Link>,
      );
    } else {
      nodes.push(linkText);
    }
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] };

function blocks(text: string): Block[] {
  const result: Block[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const current = result.at(-1);
    if (bullet) {
      if (current?.kind === "ul") current.items.push(bullet[1]);
      else result.push({ kind: "ul", items: [bullet[1]] });
    } else if (numbered) {
      if (current?.kind === "ol") current.items.push(numbered[1]);
      else result.push({ kind: "ol", items: [numbered[1]] });
    } else if (line.trim() === "") {
      // A blank line ends the current block.
      if (current) result.push({ kind: "p", lines: [] });
    } else {
      // Headings aren't asked for; show them as plain paragraphs.
      const content = line.replace(/^#{1,6}\s+/, "");
      if (current?.kind === "p") current.lines.push(content);
      else result.push({ kind: "p", lines: [content] });
    }
  }
  return result.filter((block) => block.kind !== "p" || block.lines.length > 0);
}

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed text-fg">
      {blocks(text).map((block, i) => {
        if (block.kind === "p") {
          return (
            <p key={i} className="whitespace-pre-wrap">
              {inline(block.lines.join("\n"), `p${i}`)}
            </p>
          );
        }
        const List = block.kind === "ul" ? "ul" : "ol";
        return (
          <List
            key={i}
            className={`space-y-1 pl-5 ${block.kind === "ul" ? "list-disc" : "list-decimal"} marker:text-faint`}
          >
            {block.items.map((item, j) => (
              <li key={j}>{inline(item, `l${i}-${j}`)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
