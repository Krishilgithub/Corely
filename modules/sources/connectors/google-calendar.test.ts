import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("googleapis", async () => (await import("./google-test-harness")).googleapisMock());
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/modules/sources/pipeline", () => ({
  upsertDocument: vi.fn(async () => ({ documentId: "d", status: "added" })),
  deleteDocuments: vi.fn(async (i: { externalIds: string[] }) => i.externalIds.length),
  purgeUnseen: vi.fn(async () => 0),
}));

import { deleteDocuments, purgeUnseen, upsertDocument } from "@/modules/sources/pipeline";
import { fakeDb, googleError, googleFakes, invalidGrantError, resetFakes } from "./google-test-harness";
import { buildCalendarEventDocument, conferenceLink, inWindow, syncGoogleCalendar } from "./google-calendar";

const ctx = { runId: "run-1", trigger: "schedule" as const };
const upsert = vi.mocked(upsertDocument);
const del = vi.mocked(deleteDocuments);
const purge = vi.mocked(purgeUnseen);
const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

function event(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    status: "confirmed",
    summary: `Planning ${id}`,
    htmlLink: `https://calendar.google.com/event?eid=${id}`,
    updated: "2026-11-01T10:00:00.000Z",
    start: { dateTime: iso(2), timeZone: "Europe/London" },
    end: { dateTime: iso(2.05) },
    organizer: { email: "Lead@Acme.test", displayName: "Lead" },
    attendees: [
      { email: "ana@acme.test", displayName: "Ana", responseStatus: "accepted" },
      { email: "ben@partner.test", responseStatus: "tentative", optional: true },
      { email: "room-1@resource.calendar.google.com", displayName: "Room 1", resource: true },
    ],
    location: "HQ",
    hangoutLink: "https://meet.google.com/abc-defg-hij",
    description: "<p>Agenda:<br>1. Budget &amp; hiring</p>",
    ...extra,
  };
}

function source(overrides: Record<string, unknown> = {}) {
  return { id: "src-c", workspaceId: "ws", type: "google_calendar", accessToken: "a", refreshToken: "r", config: { email: "me@acme.test" }, syncCursor: {}, ...overrides };
}

function fakeCalendar() {
  const calendar = { events: { list: vi.fn(), get: vi.fn() } };
  googleFakes.calendar = calendar;
  return calendar;
}

beforeEach(() => {
  resetFakes();
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
});

describe("buildCalendarEventDocument", () => {
  it("indexes title, time, organizer, attendees with responses, location, video link and description", () => {
    const doc = buildCalendarEventDocument(event("e1"), "me@acme.test");
    expect(doc.title).toBe("Planning e1");
    expect(doc.content).toContain("Organizer: Lead <Lead@Acme.test>");
    expect(doc.content).toContain("Ana <ana@acme.test> (accepted)");
    expect(doc.content).toContain("ben@partner.test (optional) (maybe)");
    expect(doc.content).toContain("Location: HQ; Room 1");
    expect(doc.content).toContain("Video call: https://meet.google.com/abc-defg-hij");
    expect(doc.content).toContain("1. Budget & hiring");
    expect(doc.content).toMatch(/When: .* UTC to .* UTC \(Europe\/London\)/);
    expect(doc.sourceUpdatedAt).toEqual(new Date("2026-11-01T10:00:00.000Z"));
  });

  it("restricts access to organizer, attendees and the connected account (rooms excluded)", () => {
    const doc = buildCalendarEventDocument(event("e1"), "me@acme.test");
    expect(doc.access.mode).toBe("restricted");
    expect(doc.access.principals!.map(p => p.id).sort()).toEqual(["ana@acme.test", "ben@partner.test", "lead@acme.test", "me@acme.test"]);
  });

  it("handles all-day events and conference entry points", () => {
    const doc = buildCalendarEventDocument(
      event("e2", { start: { date: "2026-12-24" }, end: { date: "2026-12-26" }, hangoutLink: undefined, conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:1" }, { entryPointType: "video", uri: "https://zoom.us/j/1" }] } }),
      null
    );
    expect(doc.content).toContain("When: 2026-12-24 to 2026-12-25 (all day)");
    expect(doc.metadata.conference_link).toBe("https://zoom.us/j/1");
    expect(conferenceLink({})).toBeNull();
  });

  it("window is 90 days back to 180 days ahead", () => {
    expect(inWindow(event("a", { start: { dateTime: iso(-89) }, end: { dateTime: iso(-89) } }))).toBe(true);
    expect(inWindow(event("b", { start: { dateTime: iso(-91) }, end: { dateTime: iso(-91) } }))).toBe(false);
    expect(inWindow(event("c", { start: { dateTime: iso(181) }, end: { dateTime: iso(181) } }))).toBe(false);
  });
});

describe("syncGoogleCalendar", () => {
  it("full sync: windowed, single events, all pages, purge, stores the sync token", async () => {
    fakeDb.state.source = source();
    const cal = fakeCalendar();
    cal.events.list
      .mockResolvedValueOnce({ data: { items: [event("e1")], nextPageToken: "p2" } })
      .mockResolvedValueOnce({ data: { items: [event("e2")], nextSyncToken: "sync-1" } });
    await syncGoogleCalendar("src-c", ctx);

    const first = cal.events.list.mock.calls[0][0];
    expect(first).toMatchObject({ calendarId: "primary", singleEvents: true });
    expect(Date.parse(first.timeMin)).toBeLessThan(Date.now() - 89 * DAY);
    expect(Date.parse(first.timeMax)).toBeGreaterThan(Date.now() + 179 * DAY);
    expect(cal.events.list.mock.calls[1][0]).toMatchObject({ pageToken: "p2" });
    expect(upsert.mock.calls.map(c => c[0].externalId)).toEqual(["primary:e1", "primary:e2"]);
    expect(upsert.mock.calls[0][0]).toMatchObject({ fileType: "calendar_event", runId: "run-1" });
    expect(purge).toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ syncTokens: { primary: "sync-1" }, calendarsKey: "primary" });
  });

  it("incremental: uses the sync token, deletes cancelled events, indexes changed ones", async () => {
    fakeDb.state.source = source({ syncCursor: { syncTokens: { primary: "sync-1" }, calendarsKey: "primary", fullSyncedAt: new Date().toISOString() } });
    const cal = fakeCalendar();
    cal.events.list.mockResolvedValue({ data: { items: [event("e1", { status: "cancelled" }), event("e3")], nextSyncToken: "sync-2" } });
    await syncGoogleCalendar("src-c", ctx);
    expect(cal.events.list.mock.calls[0][0]).toMatchObject({ syncToken: "sync-1", showDeleted: true });
    expect(cal.events.list.mock.calls[0][0].timeMin).toBeUndefined();
    expect(upsert.mock.calls.map(c => c[0].externalId)).toEqual(["primary:e3"]);
    expect(del.mock.calls[0][0].externalIds).toEqual(["primary:e1"]);
    expect(purge).not.toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ syncTokens: { primary: "sync-2" } });
  });

  it("falls back to a full sync when the sync token expired (410)", async () => {
    fakeDb.state.source = source({ syncCursor: { syncTokens: { primary: "old" }, calendarsKey: "primary", fullSyncedAt: new Date().toISOString() } });
    const cal = fakeCalendar();
    cal.events.list.mockRejectedValueOnce(googleError(410, "fullSyncRequired")).mockResolvedValueOnce({ data: { items: [event("e1")], nextSyncToken: "fresh" } });
    await syncGoogleCalendar("src-c", ctx);
    expect(cal.events.list.mock.calls[1][0].timeMin).toBeDefined();
    expect(purge).toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ syncTokens: { primary: "fresh" } });
  });

  it("ends with a clear Reconnect Google error when the grant is revoked", async () => {
    fakeDb.state.source = source();
    fakeCalendar();
    googleFakes.authError = invalidGrantError();
    await expect(syncGoogleCalendar("src-c", ctx)).rejects.toThrow(/^Reconnect Google: .*Google Calendar/);
  });
});
