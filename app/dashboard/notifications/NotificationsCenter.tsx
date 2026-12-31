"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { format, formatDistanceToNow } from "date-fns";
import Link from "next/link";
import { ArrowRight, Bell, BellDot, CheckCheck, ChevronRight, Inbox, Mail, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { Skeleton } from "../components/Skeleton";
import { TopBarActions } from "../components/mobile/TopBarActions";
import { formatTimeAgo } from "../components/time-ago";
import { usePendingApprovals } from "../approvals/use-pending-approvals";
import {
  type AppNotification,
  type NotificationPage,
  NOTIFICATIONS_CHANGED,
  NotificationIcon,
  announceNotificationsChanged,
  internalLink,
} from "./notification-utils";
import { groupByDay } from "./notification-groups";

const PAGE_SIZE = 20;

type Filter = "all" | "unread";

export default function NotificationsCenter() {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<NotificationPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const load = useCallback(async (opts: { quiet?: boolean } = {}) => {
    if (!opts.quiet) setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
      if (filter === "unread") qs.set("unread", "true");
      const res = await apiFetch<NotificationPage>(`/api/notifications?${qs}`);
      // Reading the last item on the last page of "Unread" can empty that page; step back.
      if (res.notifications.length === 0 && res.total > 0 && page > 1) {
        setPage(Math.max(1, Math.ceil(res.total / PAGE_SIZE)));
        return;
      }
      setData(res);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load notifications."));
    } finally {
      setLoading(false);
    }
  }, [filter, page]);

  useEffect(() => { load(); }, [load]);

  // Pull to refresh on phones.
  useRefreshHandler(() => load({ quiet: true }));

  // Stay in step when the Topbar bell marks things read.
  useEffect(() => {
    const onChange = () => load({ quiet: true });
    window.addEventListener(NOTIFICATIONS_CHANGED, onChange);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, onChange);
  }, [load]);

  const changeFilter = (next: Filter) => {
    if (next === filter) return;
    setData(null);
    setFilter(next);
    setPage(1);
  };

  const markRead = async (n: AppNotification): Promise<boolean> => {
    if (n.isRead) return true;
    setPendingId(n.id);
    try {
      await apiFetch(`/api/notifications/${n.id}/read`, { method: "PATCH" });
      setData(prev => prev && {
        ...prev,
        unreadCount: Math.max(0, prev.unreadCount - 1),
        notifications: prev.notifications.map(x => (x.id === n.id ? { ...x, isRead: true } : x)),
      });
      announceNotificationsChanged();
      return true;
    } catch (err) {
      toast.error("Couldn't mark the notification as read", { description: errorMessage(err) });
      return false;
    } finally {
      setPendingId(null);
    }
  };

  const openNotification = async (n: AppNotification) => {
    const href = internalLink(n.link);
    await markRead(n);
    if (href) router.push(href);
    else if (filter === "unread") load({ quiet: true });
  };

  const markAllRead = async () => {
    setMarkingAll(true);
    try {
      const res = await apiFetch<{ updated: number }>("/api/notifications", { method: "PATCH" });
      toast.success(res.updated === 1 ? "Marked 1 notification as read" : `Marked ${res.updated} notifications as read`);
      announceNotificationsChanged();
      setPage(1);
      await load({ quiet: true });
    } catch (err) {
      toast.error("Couldn't mark notifications as read", { description: errorMessage(err) });
    } finally {
      setMarkingAll(false);
    }
  };

  const unreadCount = data?.unreadCount ?? 0;
  const items = data?.notifications ?? [];
  const today = new Date().toDateString();
  const todayCount = items.filter(n => new Date(n.createdAt).toDateString() === today).length;
  const pending = usePendingApprovals();

  return (
    <div className="db-content notif-page">
      {/* Phones: "Mark all as read" sits in the top bar. */}
      <TopBarActions>
        <button
          type="button"
          className="mtb-icon-btn press notif-markall"
          onClick={markAllRead}
          disabled={markingAll || unreadCount === 0}
          aria-busy={markingAll}
          aria-label={unreadCount > 0 ? `Mark all ${unreadCount} as read` : "Mark all as read"}
          title="Mark all as read"
        >
          <CheckCheck size={20} aria-hidden="true" />
        </button>
      </TopBarActions>
      <PageHeader
        title="Notifications"
        subtitle="Updates from your workspace, newest first. Select one to open what it's about."
        className="notif-header"
        actions={
          <button
            type="button"
            className="ui-btn ui-btn--secondary"
            onClick={markAllRead}
            disabled={markingAll || unreadCount === 0}
            aria-busy={markingAll}
          >
            <CheckCheck size={16} aria-hidden="true" />
            {markingAll ? "Marking…" : "Mark all as read"}
          </button>
        }
      />

      <div className="notif-kpis">
        <StatTile
          icon={<BellDot />}
          well={unreadCount > 0 ? "accent" : "neutral"}
          label="Unread"
          value={data ? unreadCount : "–"}
          loading={!data && loading}
          note={unreadCount > 0 ? "Need a look" : "All caught up"}
          noteTone={unreadCount > 0 ? "warning" : "success"}
        />
        <StatTile
          icon={<Inbox />}
          well="neutral"
          label="Today"
          value={data ? todayCount : "–"}
          loading={!data && loading}
          note="On this page"
        />
        <StatTile
          icon={<Bell />}
          well="neutral"
          label="All notifications"
          value={data ? data.total : "–"}
          loading={!data && loading}
          note={filter === "unread" ? "Unread only" : "Newest first"}
        />
      </div>

      <div className="notif-layout">
      <div className="notif-main">
      <div className="notif-toolbar">
        <FilterToolbar
          filters={[
            {
              id: "read",
              label: "Show",
              options: [{ value: "unread", label: "Unread only", count: data ? unreadCount : undefined }],
              value: filter,
              onChange: (v) => changeFilter(v as Filter),
              emptyValue: "all",
            },
          ]}
        />
      </div>

      {error ? (
        <ErrorState title="Couldn't load notifications" message={error} onRetry={() => load()} />
      ) : loading && !data ? (
        <div className="notif-list ui-card" role="status" aria-busy="true" aria-label="Loading notifications">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="notif-skeleton-row">
              <Skeleton width={32} height={32} borderRadius={8} />
              <div className="notif-skeleton-text">
                <Skeleton width="40%" height={16} />
                <Skeleton width="75%" height={14} />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="ui-card">
          <EmptyState
            icon={<Bell />}
            title={filter === "unread" ? "You're all caught up" : "No notifications yet"}
            description={
              filter === "unread"
                ? "Nothing unread. New syncs, team changes and alerts will show up here."
                : "When sources finish syncing, teammates join or something needs your attention, it shows up here."
            }
          />
        </div>
      ) : (
        <>
          <div className="notif-groups" aria-busy={loading}>
            {groupByDay(items).map(group => (
              <section key={group.label} className="notif-group" aria-label={group.label}>
                <h2 className="notif-group__label">
                  {group.label}
                  <span className="notif-group__count">{group.items.length}</span>
                </h2>
                <ul className="notif-list ui-card">
                  {group.items.map(n => {
                    const href = internalLink(n.link);
                    const created = new Date(n.createdAt);
                    return (
                      <li key={n.id} className="notif-item" data-unread={n.isRead ? "false" : "true"}>
                        <button
                          type="button"
                          className="notif-item__main"
                          onClick={() => openNotification(n)}
                          disabled={pendingId === n.id}
                        >
                          <span className="db-notif-icon" data-type={n.iconType}><NotificationIcon type={n.iconType} /></span>
                          <span className="notif-item__text">
                            <span className="notif-item__title">
                              {!n.isRead && <span className="notif-unread-dot" aria-hidden="true" />}
                              {n.title}
                              {!n.isRead && <span className="sr-only"> (unread)</span>}
                            </span>
                            <span className="notif-item__message">{n.message}</span>
                            <time className="notif-item__time" dateTime={n.createdAt} title={format(created, "PPpp")}>
                              <span className="notif-time-long">{formatDistanceToNow(created, { addSuffix: true })}</span>
                              <span className="notif-time-short">{formatTimeAgo(n.createdAt)}</span>
                            </time>
                          </span>
                          {href && <ChevronRight className="notif-item__chevron" size={16} aria-hidden="true" />}
                        </button>
                        {!n.isRead && (
                          <button
                            type="button"
                            className="ui-btn ui-btn--ghost ui-btn--sm notif-item__mark"
                            onClick={async () => {
                              if ((await markRead(n)) && filter === "unread") load({ quiet: true });
                            }}
                            disabled={pendingId === n.id}
                            aria-label={`Mark "${n.title}" as read`}
                          >
                            Mark read
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} noun="notifications" />
        </>
      )}
      </div>

      <aside className="ui-card notif-rail" aria-label="Notifications overview">
        <section className="notif-rail__section notif-rail__intro">
          <h2 className="notif-rail__heading">Related</h2>
          <p className="type-caption notif-rail__text">Syncs, approvals, team changes and insights land here.</p>
        </section>
        <section className="notif-rail__section">
          <Link href="/dashboard/approvals" className="notif-rail__link">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>
              <strong>Waiting for approval</strong>
              <span className="type-caption">{pending > 0 ? `${pending} action${pending === 1 ? "" : "s"} need${pending === 1 ? "s" : ""} you` : "Nothing waiting"}</span>
            </span>
            {pending > 0 && <span className="ui-badge ui-badge--warning tabular">{pending}</span>}
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
          <Link href="/dashboard/profile" className="notif-rail__link">
            <Mail size={16} aria-hidden="true" />
            <span>
              <strong>Email digest</strong>
              <span className="type-caption">Choose how often Noviant emails you a summary.</span>
            </span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      </aside>
      </div>
    </div>
  );
}
