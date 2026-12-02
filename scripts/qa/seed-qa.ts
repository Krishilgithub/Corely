// QA seed: fills the workspace of an already-registered user with realistic data.
// Usage: DATABASE_URL=... npx tsx seed-qa.ts admin@acme-qa.test
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString: process.env.DATABASE_URL })) });
const days = (n: number) => new Date(Date.now() - n * 86400000);

async function main() {
  const email = process.argv[2];
  const admin = await prisma.user.findUniqueOrThrow({ where: { email } });
  const ws = admin.workspaceId;
  const roles = await prisma.workspaceRole.findMany({ where: { workspaceId: ws } });
  const role = (n: string) => roles.find((r) => r.name.toLowerCase().includes(n))?.id ?? null;
  const pw = await bcrypt.hash("QaPassw0rd!", 10);

  const people = [
    ["Priya Raman", "priya@acme-qa.test", "developer"],
    ["Marcus Chen", "marcus@acme-qa.test", "product"],
    ["Elena Torres", "elena@acme-qa.test", "viewer"],
    ["Sam Okafor", "sam@acme-qa.test", "developer"],
  ];
  const users = [];
  for (const [name, mail, r] of people) {
    users.push(await prisma.user.upsert({
      where: { email: mail }, update: {},
      create: { workspaceId: ws, email: mail, name, passwordHash: pw, role: "member", roleId: role(r), createdAt: days(20) },
    }));
  }

  const src = async (type: string, name: string, status: string, items: number, synced: Date | null, err?: string) =>
    prisma.source.create({ data: { workspaceId: ws, userId: admin.id, type, name, status, itemsIndexed: items, lastSyncedAt: synced, errorMessage: err ?? null, accessToken: "qa", config: { visibility: "everyone" } } });
  const notion = await src("notion", "Acme Notion", "synced", 42, days(0.1));
  const drive = await src("google_drive", "Engineering Drive", "synced", 118, days(0.5));
  const slack = await src("slack", "Acme Slack", "error", 0, null, "Slack rejected the token (token_revoked). Reconnect Slack to resume syncing.");
  const linear = await src("linear", "Linear – Platform", "synced", 64, days(2));
  const github = await src("github", "acme/platform", "idle", 0, null);

  const docs = [
    [notion, "Q4 Platform Roadmap", "notion", "https://notion.so/acme/q4-roadmap"],
    [notion, "Incident Review: Billing outage (Nov 12)", "notion", "https://notion.so/acme/incident-billing"],
    [notion, "Onboarding Guide for Engineers", "notion", "https://notion.so/acme/onboarding"],
    [notion, "Pricing Decision Log", "notion", "https://notion.so/acme/pricing-log"],
    [drive, "Atlas Migration Plan.docx", "docx", "https://docs.google.com/document/d/atlas"],
    [drive, "Security Questionnaire – Globex.xlsx", "sheet", "https://docs.google.com/spreadsheets/d/globex"],
    [drive, "Board Deck – October.pdf", "pdf", "https://drive.google.com/file/d/board"],
    [linear, "PLAT-412 Move sync jobs to the worker", "linear", "https://linear.app/acme/issue/PLAT-412"],
    [linear, "PLAT-398 SSO with Okta", "linear", "https://linear.app/acme/issue/PLAT-398"],
    [linear, "PLAT-377 Reduce p95 search latency", "linear", "https://linear.app/acme/issue/PLAT-377"],
  ] as const;
  const docRows = [];
  for (let i = 0; i < 34; i++) {
    const [s, title, fileType, url] = docs[i % docs.length];
    docRows.push(await prisma.document.create({ data: {
      workspaceId: ws, sourceId: s.id, externalId: `qa-${i}`, title: i < docs.length ? title : `${title} (v${Math.floor(i / docs.length) + 1})`,
      fileType, url, rawContent: `${title}. Owner: Priya. Status: in progress. This document covers scope, risks and next steps.`, indexedAt: days(i % 9), contentHash: `h${i}`,
    } }));
  }

  const proj = await prisma.project.create({ data: { workspaceId: ws, name: "Atlas Migration", key: "ATL", description: "Move the billing platform to the new event pipeline.", status: "active", phase: "build", ownerId: users[0].id, startDate: days(40), targetDate: days(-30), aliases: ["Atlas", "billing migration"] } });
  await prisma.project.create({ data: { workspaceId: ws, name: "Okta SSO", key: "SSO", description: "Single sign-on for enterprise customers.", status: "planning", phase: "discovery", ownerId: users[1].id } });
  await prisma.projectSourceLink.create({ data: { projectId: proj.id, sourceId: linear.id, scopeType: "workspace", scopeId: "all", scopeName: "All of Linear – Platform" } });

  const mem = [
    ["decision", "Use Postgres + pgvector instead of a separate vector DB", "Decided in the Oct architecture review to keep embeddings in Postgres to cut ops cost.", "Acme Notion"],
    ["decision", "Annual plans get a 15% discount", "Pricing committee approved the annual discount on Nov 3.", "Pricing Decision Log"],
    ["knowledge", "On-call rotation changes on Mondays at 10:00 UTC", "Hand-off happens in #oncall with a written summary.", "Onboarding Guide"],
    ["insight", "Billing outage root cause: expired webhook secret", "The Stripe webhook secret rotated without updating the worker env.", "Incident Review"],
    ["discussion", "Should Atlas ship behind a feature flag?", "Open question from the Nov 20 sync; leaning yes for the first two customers.", "Linear – Platform"],
  ];
  for (const [category, title, content, sourceName] of mem) {
    await prisma.orgMemory.create({ data: { workspaceId: ws, category, title, content, sourceName, badges: [category], projectId: category === "discussion" ? proj.id : null, type: category === "decision" ? "decision" : null } });
  }

  for (const [title, q, a] of [
    ["Atlas migration status", "What's the status of the Atlas migration?", "Atlas is in the build phase. The sync-job move (PLAT-412) is in progress and the target date is end of December [1]."],
    ["Billing outage root cause", "Why did billing go down on Nov 12?", "The Stripe webhook secret rotated without the worker being updated [1]."],
    ["Onboarding checklist", "What should a new engineer do in week one?", "Follow the onboarding guide: laptop setup, on-call shadowing and the architecture walkthrough [1]."],
  ]) {
    const s = await prisma.chatSession.create({ data: { workspaceId: ws, title } });
    await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "user", text: q } });
    await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "corely", text: a, sources: [{ title: docRows[0].title, url: docRows[0].url, sourceType: "notion", score: 0.82 }] } });
  }

  const teamA = await prisma.team.create({ data: { workspaceId: ws, name: "Platform", members: 3, icon: "Cpu", iconBg: "#FFF3EA", iconColor: "#6D28D9", healthColor: "#16A34A", collab: "High", knowColor: "#16A34A", focus: "Atlas", focusBg: "#FFF3EA", focusColor: "#6D28D9", users: { connect: [{ id: users[0].id }, { id: users[3].id }, { id: admin.id }] } } });
  await prisma.team.create({ data: { workspaceId: ws, name: "Product", members: 1, icon: "Compass", iconBg: "#E0F2FE", iconColor: "#0284C7", healthColor: "#16A34A", collab: "Medium", knowColor: "#0EA5E9", focus: "SSO", focusBg: "#E0F2FE", focusColor: "#0284C7", users: { connect: [{ id: users[1].id }] } } });
  void teamA;

  // Icon types match what lib/notifications.ts callers send, so QA screenshots show real icons.
  for (const [title, message, link, read, iconType] of [
    ["Slack sync failed", "Slack rejected the token. Reconnect Slack to resume syncing.", "/dashboard/sources", false, "AlertTriangle"],
    ["Engineering Drive synced", "118 items indexed.", "/dashboard/sources", false, "CheckCircle2"],
    ["New project memory", "3 decisions extracted from Atlas Migration.", "/dashboard/projects", true, "Sparkles"],
    ["Priya joined the workspace", "Priya Raman accepted the invite.", "/dashboard/teams", true, "UserPlus"],
  ] as const) {
    await prisma.notification.create({ data: { workspaceId: ws, userId: admin.id, title, message, link, isRead: read, iconType } });
  }
  for (const [action, details, d] of [["password.change", "Admin changed their password", 1], ["source.connect", "Connected Acme Notion", 3], ["source.connect", "Connected Engineering Drive", 3], ["member.invite", "Invited priya@acme-qa.test", 5]] as const) {
    await prisma.auditLog.create({ data: { workspaceId: ws, userId: admin.id, action, details, createdAt: days(d) } });
  }
  const wf = await prisma.workflow.create({ data: { workspaceId: ws, title: "Weekly project digest", desc: "Summarise project memory changes every Monday.", icon: "Mail", iconBg: "#FFF3EA", iconCol: "#6D28D9", triggerType: "Schedule", triggerIcon: "Clock", triggerDesc: "Every Monday 09:00", status: "Draft", owner: "AD", ownerBg: "#FFF3EA", ownerName: admin.name ?? "Admin" } });
  await prisma.workflowActivity.create({ data: { workspaceId: ws, workflowId: wf.id, workflowTitle: wf.title, status: "recorded" } });
  console.log("seeded workspace", ws);
}
main().finally(() => prisma.$disconnect());
