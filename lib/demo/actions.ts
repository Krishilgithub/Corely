/**
 * Outside actions in a demo workspace (lib/demo/index.ts): recorded, never sent. Separate from
 * index.ts so the workflow engine can import it without an import cycle.
 */
import { prisma } from "@/lib/db";
import type { AnyActionDefinition } from "@/lib/actions/types";
import { isDemoSettings } from "./flags";

export async function isDemoWorkspace(workspaceId: string): Promise<boolean> {
  try {
    const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
    return isDemoSettings(ws?.settings);
  } catch {
    return false; // can't tell: treat it as a normal workspace
  }
}

function preview(text: unknown, max = 280): string {
  const s = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** What a demo action would have done, in words. */
export function describeDemoAction(action: Pick<AnyActionDefinition, "type" | "label">, input: Record<string, unknown>): { summary: string; detail: string } {
  switch (action.type) {
    case "slack.post_message":
      return { summary: `Posted to ${String(input.channel ?? "Slack")} (demo, not sent)`, detail: preview(input.text) };
    case "email.send": {
      const to = Array.isArray(input.to) ? input.to.join(", ") : String(input.to ?? "");
      return { summary: `Emailed ${to} (demo, not sent)`, detail: preview(`${input.subject ?? ""}: ${input.body ?? ""}`) };
    }
    default:
      return { summary: `${action.label} (demo, not sent)`, detail: preview(JSON.stringify(input)) };
  }
}

/**
 * Run an outside action in a demo workspace: record it instead of calling the tool. The person who
 * approved it gets a notification showing what would have been sent.
 */
export async function simulateDemoAction(
  action: Pick<AnyActionDefinition, "type" | "label">,
  ctx: { workspaceId: string; actorId: string; runId?: string | null },
  input: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { summary, detail } = describeDemoAction(action, input);
  await prisma.notification.create({
    data: {
      workspaceId: ctx.workspaceId,
      userId: ctx.actorId,
      title: summary,
      message: detail || "Nothing was sent: this is a demo workspace.",
      iconType: "Send",
      link: "/dashboard/pipeline",
    },
  });
  return { demo: true, simulated: true, summary, detail, ...(ctx.runId ? { runId: ctx.runId } : {}) };
}
