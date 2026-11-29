"use client";

import { AlertTriangle, Bell, CheckCircle2, Cpu, Database, Sparkles, UserPlus } from "lucide-react";

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  iconType: string;
  isRead: boolean;
  link: string | null;
  createdAt: string;
}

export interface NotificationPage {
  notifications: AppNotification[];
  total: number;
  unreadCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** Fired on window when read state changes, so the Topbar bell and the page stay in step. */
export const NOTIFICATIONS_CHANGED = "corely:notifications-changed";

export function announceNotificationsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
}

/**
 * A notification's link is meant to be a dashboard path. Only same-origin paths are
 * followed, so a stored link can never send someone to another site or run script.
 */
export function internalLink(link: string | null | undefined): string | null {
  if (!link) return null;
  const trimmed = link.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
  return trimmed;
}

export function NotificationIcon({ type }: { type: string }) {
  switch (type) {
    case "Sparkles": return <Sparkles aria-hidden="true" />;
    case "CheckCircle2": return <CheckCircle2 aria-hidden="true" />;
    case "AlertTriangle": return <AlertTriangle aria-hidden="true" />;
    case "Cpu": return <Cpu aria-hidden="true" />;
    case "UserPlus": return <UserPlus aria-hidden="true" />;
    case "Database": return <Database aria-hidden="true" />;
    default: return <Bell aria-hidden="true" />;
  }
}
