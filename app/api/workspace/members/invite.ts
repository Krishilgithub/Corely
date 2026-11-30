/**
 * Inviting someone to a workspace (ENT-31). Shared by POST /api/workspace/members and
 * POST /api/teams/members (the Invite dialogs).
 *
 * - A new email creates the account (with a temporary password, emailed) and its membership.
 * - An email that already has a Corely account gets a membership of this workspace instead of a
 *   409: the person keeps their password and sees the workspace in their switcher.
 * - The plan's seat limit is checked first (lib/billing/limits.ts).
 */
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { createNotification } from "@/lib/notifications";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit } from "@/lib/billing/limits";
import { addMembership, legacyRoleFor } from "@/lib/memberships";
import { escapeHtml, inviteEmailHtml } from "@/app/api/teams/members/invite-email";
import { brandLight } from "@/lib/theme/brand-tokens";

export const inviteSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1, "Name is required").max(100, "Keep the name under 100 characters"),
  roleId: z.string().uuid("Invalid Role ID"),
  teamIds: z.array(z.string().uuid()).max(50).optional(),
});

export type InviteInput = z.infer<typeof inviteSchema>;

export class InviteError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface InviteResult {
  user: { id: string; email: string; name: string | null; roleId: string | null; roleName: string | undefined; teams: string[] };
  existingAccount: boolean;
  emailSent: boolean;
  temporaryPassword: string | null;
}

function addedToWorkspaceHtml(input: { name: string; workspaceName: string; loginUrl: string }): string {
  const name = escapeHtml(input.name);
  const ws = escapeHtml(input.workspaceName);
  const loginUrl = escapeHtml(input.loginUrl);
  return `
      <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; border: 1px solid #e4e4e7; border-radius: 8px;">
        <h2 style="color: ${brandLight.text};">You've been added to ${ws}</h2>
        <p>Hi ${name},</p>
        <p>You now have access to the <strong>${ws}</strong> workspace on Corely. Sign in with your usual email and password, then pick the workspace from the switcher at the top of the page.</p>
        <a href="${loginUrl}" style="display: inline-block; background-color: ${brandLight.fill}; color: ${brandLight.fg}; padding: 10px 20px; text-decoration: none; border-radius: 6px; margin-top: 10px;">Open Corely</a>
      </div>
    `;
}

export async function inviteToWorkspace(
  actor: { id: string; workspaceId: string; name?: string | null },
  input: InviteInput,
  request?: Request | null
): Promise<InviteResult> {
  const workspaceId = actor.workspaceId;
  const email = input.email.trim();
  const teamIds = Array.from(new Set(input.teamIds ?? []));

  const role = await prisma.workspaceRole.findFirst({ where: { id: input.roleId, workspaceId } });
  if (!role) throw new InviteError("Invalid Role", 400);

  // Every team must belong to this workspace (ENT-13).
  if (teamIds.length > 0) {
    const teams = await prisma.team.findMany({ where: { id: { in: teamIds }, workspaceId }, select: { id: true } });
    if (teams.length !== teamIds.length) throw new InviteError("Some of those teams are not in this workspace", 400);
  }

  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true, name: true, workspaceId: true, status: true, _count: { select: { memberships: true } } },
  });

  if (existing) {
    const membership = await prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: existing.id, workspaceId } },
      select: { status: true },
    });
    const legacyMember = existing._count.memberships === 0 && existing.workspaceId === workspaceId;
    if (membership?.status === "active" || legacyMember) {
      throw new InviteError("This person is already a member of this workspace", 409);
    }
    if (membership?.status === "deactivated") {
      throw new InviteError("This person was deactivated in this workspace. Reactivate them in Settings, Members.", 409);
    }
  }

  await assertWithinLimit(workspaceId, "seats");

  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
  let userId: string;
  let userEmail: string;
  let userName: string | null;
  let generatedPassword: string | null = null;

  if (existing) {
    await addMembership(existing.id, workspaceId, role.id);
    userId = existing.id;
    userEmail = existing.email;
    userName = existing.name;
  } else {
    generatedPassword = crypto.randomBytes(8).toString("hex");
    const passwordHash = await bcrypt.hash(generatedPassword, 10);
    const created = await prisma.user.create({
      data: {
        email,
        name: input.name,
        passwordHash,
        // Legacy field: some routes still read role === "admin", so it follows the workspace role.
        role: legacyRoleFor(role.permissions),
        roleId: role.id,
        workspaceId,
        memberships: { create: { workspaceId, roleId: role.id, status: "active" } },
      },
    });
    userId = created.id;
    userEmail = created.email;
    userName = created.name;
  }

  if (teamIds.length > 0) {
    await prisma.user.update({ where: { id: userId }, data: { teams: { connect: teamIds.map((id) => ({ id })) } } });
    // Keep each team's stored member count in step with its real list (as /api/teams/:id/members does).
    for (const teamId of teamIds) {
      await prisma.team.update({ where: { id: teamId }, data: { members: { increment: 1 } } });
    }
  }
  const teams = teamIds.length
    ? (await prisma.team.findMany({ where: { id: { in: teamIds } }, select: { name: true } })).map((t) => t.name)
    : [];

  const html = generatedPassword
    ? inviteEmailHtml({ name: input.name, temporaryPassword: generatedPassword, loginUrl: appUrl("/login") })
    : addedToWorkspaceHtml({ name: userName || input.name, workspaceName: workspace?.name || "a workspace", loginUrl: appUrl("/login") });
  let emailSent = false;
  try {
    const subject = generatedPassword ? "You've been invited to Corely" : `You've been added to ${workspace?.name || "a Corely workspace"}`;
    const res = await sendEmail(userEmail, subject, html);
    emailSent = res.success;
  } catch (err) {
    console.error("Invite email failed:", (err as Error)?.message);
  }

  await logAudit({
    workspaceId,
    userId: actor.id,
    action: "member.invite",
    details: `Invited ${userEmail} as ${role.name}${existing ? " (existing account)" : ""}`,
    targetType: "user",
    targetId: userId,
    metadata: { role: role.name, existingAccount: Boolean(existing), emailSent, teams: teamIds.length },
    request,
  });

  await createNotification({
    workspaceId,
    title: "New Team Member",
    message: `${userName || input.name} has been invited to join the workspace.`,
    iconType: "UserPlus",
  });

  return {
    user: { id: userId, email: userEmail, name: userName, roleId: role.id, roleName: role.name, teams },
    existingAccount: Boolean(existing),
    emailSent,
    // Only send the temporary password back when the person has no other way to get it (the email
    // failed), or in local development. The UI shows it once. Existing accounts keep their password.
    temporaryPassword: generatedPassword && (!emailSent || process.env.NODE_ENV !== "production") ? generatedPassword : null,
  };
}
