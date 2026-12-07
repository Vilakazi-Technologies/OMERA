"use client";

import { createElement, memo, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { parseMarkdownLite, type Block, type Run } from "@/lib/markdown-lite";
import type { ChatMessage } from "@/lib/types";

function renderRuns(runs: Run[], keyPrefix: string): ReactNode[] {
  return runs.map((run, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (run.type) {
      case "bold":
        return (
          <strong key={key} className="font-semibold text-white">
            {run.text}
          </strong>
        );
      case "code":
        return (
          <code
            key={key}
            className="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.85em] text-white/90"
          >
            {run.text}
          </code>
        );
      case "link":
        return (
          <a
            key={key}
            href={run.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-white underline decoration-white/40 underline-offset-2 hover:decoration-white"
          >
            {run.text}
          </a>
        );
      default:
        return <span key={key}>{run.text}</span>;
    }
  });
}

const HEADING_TAGS = ["h2", "h3", "h4", "h5", "h6"] as const;
const HEADING_CLASSES = [
  "text-xl font-semibold text-white",
  "text-lg font-semibold text-white",
  "text-base font-semibold text-white",
  "text-[15px] font-semibold text-white",
  "text-[15px] font-semibold text-white",
];

function renderBlock(block: Block, index: number): ReactNode {
  const key = `block-${index}`;
  switch (block.type) {
    case "heading": {
      const level = Math.min(Math.max(block.level, 1), 5);
      return createElement(
        HEADING_TAGS[level - 1],
        { key, className: HEADING_CLASSES[level - 1] },
        ...renderRuns(block.runs, key),
      );
    }
    case "list":
      return block.ordered ? (
        <ol key={key} className="list-decimal space-y-1 pl-5">
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-${itemIndex}`}>{renderRuns(item, `${key}-${itemIndex}`)}</li>
          ))}
        </ol>
      ) : (
        <ul key={key} className="list-disc space-y-1 pl-5">
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-${itemIndex}`}>{renderRuns(item, `${key}-${itemIndex}`)}</li>
          ))}
        </ul>
      );
    case "code":
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-3 text-sm leading-relaxed"
        >
          <code>{block.text}</code>
        </pre>
      );
    case "table":
      return (
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {block.head.map((cell, cellIndex) => (
                  <th
                    key={`${key}-head-${cellIndex}`}
                    className="border border-white/15 px-2 py-1.5 text-left font-semibold text-white"
                  >
                    {renderRuns(cell, `${key}-head-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${key}-row-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={`${key}-row-${rowIndex}-${cellIndex}`}
                      className="border border-white/10 px-2 py-1.5"
                    >
                      {renderRuns(cell, `${key}-row-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return <p key={key}>{renderRuns(block.runs, key)}</p>;
  }
}

export const MessageBubble = memo(function MessageBubble({
  message,
}: {
  message: ChatMessage;
}) {
  const isUser = message.role === "user";
  const text = message.content.trim();
  const blocks = useMemo(
    () => (isUser ? [] : parseMarkdownLite(message.content)),
    [isUser, message.content],
  );
  if (!isUser && !text) return null;

  return (
    <article
      className={cn(
        "flex w-full flex-col gap-1.5",
        isUser ? "items-end" : "items-start",
      )}
    >
      <p className="text-xs font-medium tracking-wide text-white/35">
        {isUser ? "You" : "Omera"}
      </p>
      <div
        className={cn(
          "max-w-[min(100%,40rem)] text-[15px] leading-relaxed",
          isUser
            ? "text-right whitespace-pre-wrap text-white/70"
            : "space-y-3 text-white/90",
        )}
      >
        {isUser ? message.content : blocks.map(renderBlock)}
      </div>
    </article>
  );
});
