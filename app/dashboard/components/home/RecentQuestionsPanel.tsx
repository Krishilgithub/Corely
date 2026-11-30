"use client";

import Link from "next/link";
import { ChevronRight, MessageSquare, MessagesSquare } from "lucide-react";
import type { RecentQuestion } from "../../dashboard-data";
import { formatTimeAgo } from "../time-ago";
import PanelEmpty from "./PanelEmpty";

// The latest questions people asked Corely. Each row reopens that chat.
export default function RecentQuestionsPanel({ data }: { data: RecentQuestion[] }) {
  return (
    <section className="db-panel" aria-labelledby="db-recent-questions-title">
      <div className="db-panel-header">
        <h2 id="db-recent-questions-title" className="db-panel-title type-heading">
          <MessagesSquare aria-hidden="true" />
          Recent questions
        </h2>
        <Link href="/dashboard/ask-corely" className="db-panel-link">
          Open Ask Corely
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>

      <div className="db-panel-body db-panel-body--flush">
        {data.length === 0 ? (
          <PanelEmpty icon={MessagesSquare} title="No questions yet" hint="Ask one in the box above and it will show up here." />
        ) : (
          <ul className="db-feed-list">
            {data.map((q) => (
              <li key={q.id}>
                <Link
                  href={`/dashboard/ask-corely?session=${encodeURIComponent(q.sessionId)}`}
                  className="db-feed-row db-row-link"
                >
                  <span className="db-row-icon" aria-hidden="true">
                    <MessageSquare strokeWidth={2} />
                  </span>
                  <span className="db-feed-main">
                    <span className="db-feed-top">
                      <span className="db-question-text">{q.text}</span>
                      <span className="db-feed-time type-caption">{formatTimeAgo(q.createdAt)}</span>
                    </span>
                    <span className="db-feed-desc">In chat: {q.chatTitle}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
