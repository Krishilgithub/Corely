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

/** The logo or avatar and the name for where a memory came from. */
function originParts(item: MemoryItem, size: number) {
  if (item.sourceDocument) {
    return {
      icon: <SourceLogo type={item.sourceDocument.type} size={Math.round(size * 0.58)} tileSize={size} />,
      label: item.sourceName,
    };
  }
  const sourceKey = normaliseSourceType(item.sourceName);
  if (KNOWN_SOURCES.has(sourceKey)) {
    return { icon: <SourceLogo type={sourceKey} size={Math.round(size * 0.58)} tileSize={size} />, label: item.sourceName };
  }
  return {
    icon: <AuthorAvatar name={item.sourceName} avatarUrl={item.avatarUrl} size={size} />,
    label: isPlaceholderAuthor(item.sourceName) ? "Added manually" : item.sourceName,
  };
}

/** Where a memory came from: a document in a connected tool, or the person who saved it. */
export function MemoryOrigin({ item, size = 24 }: { item: MemoryItem; size?: number }) {
  const { icon, label } = originParts(item, size);
  return (
    <span className="mem-origin">
      {icon}
      <span className="mem-origin__text">{label}</span>
    </span>
  );
}

/** The name shown for where a memory came from. */
export function memoryOriginLabel(item: MemoryItem) {
  return originParts(item, 24).label;
}

/** Just the logo or avatar, for the phone rows. */
export function MemoryOriginIcon({ item, size = 40 }: { item: MemoryItem; size?: number }) {
  return <span className="mem-origin-icon" aria-hidden="true">{originParts(item, size).icon}</span>;
}
