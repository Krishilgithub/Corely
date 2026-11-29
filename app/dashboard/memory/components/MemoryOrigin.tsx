"use client";

import { User } from "lucide-react";
import { SourceLogo, normaliseSourceType } from "@/components/ui/source-logo";
import type { MemoryItem } from "../types";
import { initials, isPlaceholderAuthor } from "./categories";

const KNOWN_SOURCES = new Set(["google_drive", "gmail", "github", "slack", "notion", "linear", "manual_upload"]);

/** Small avatar for the person who saved a memory: their photo if they have one, otherwise initials. */
export function AuthorAvatar({ name, avatarUrl, size = 24 }: { name: string; avatarUrl: string | null; size?: number }) {
  if (avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- user avatars can be on any host
      <img className="mem-avatar" src={avatarUrl} alt="" width={size} height={size} style={{ width: size, height: size }} />
    );
  }
  if (isPlaceholderAuthor(name)) {
    return (
      <span className="mem-avatar" style={{ width: size, height: size }} aria-hidden="true">
        <User size={Math.round(size * 0.55)} />
      </span>
    );
  }
  return (
    <span className="mem-avatar" style={{ width: size, height: size }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** Where a memory came from: a document in a connected tool, or the person who saved it. */
export function MemoryOrigin({ item, size = 24 }: { item: MemoryItem; size?: number }) {
  if (item.sourceDocument) {
    return (
      <span className="mem-origin">
        <SourceLogo type={item.sourceDocument.type} size={Math.round(size * 0.58)} tileSize={size} />
        <span className="mem-origin__text">{item.sourceName}</span>
      </span>
    );
  }
  const sourceKey = normaliseSourceType(item.sourceName);
  if (KNOWN_SOURCES.has(sourceKey)) {
    return (
      <span className="mem-origin">
        <SourceLogo type={sourceKey} size={Math.round(size * 0.58)} tileSize={size} />
        <span className="mem-origin__text">{item.sourceName}</span>
      </span>
    );
  }
  const label = isPlaceholderAuthor(item.sourceName) ? "Added manually" : item.sourceName;
  return (
    <span className="mem-origin">
      <AuthorAvatar name={item.sourceName} avatarUrl={item.avatarUrl} size={size} />
      <span className="mem-origin__text">{label}</span>
    </span>
  );
}
