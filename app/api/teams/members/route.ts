import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { sendEmail } from "@/lib/email";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { createNotification } from "@/lib/notifications";
import { legacyRoleFor, writeAuditLog } from "@/app/api/workspace/members/helpers";
import { appUrl } from "@/lib/app-url";
import { inviteEmailHtml } from "./invite-email";

const onboardSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1, "Name is required").max(100, "Keep the name under 100 characters"),
  roleId: z.string().uuid("Invalid Role ID"),
  teamIds: z.array(z.string().uuid()).max(50).optional(),
});


export async function POST(request: NextRequest) {
  try {
    // RBAC Check: Only users with TEAMS_MANAGE can onboard new members
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);

    const body = await request.json().catch(() => null);
    const result = onboardSchema.safeParse(body);
    
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid input formatting", 400);
    }

    const { email, name, roleId } = result.data;
    const teamIds = Array.from(new Set(result.data.teamIds ?? []));

    // Verify role belongs to this workspace
    const role = await prisma.workspaceRole.findUnique({
      where: { id: roleId },
    });

    if (!role || role.workspaceId !== currentUser.workspaceId) {
      return errorResponse("Invalid Role", 400);
    }

    // Every team must belong to this workspace (ENT-13): a team id from another workspace
    // would otherwise attach the new person to that workspace's team.
    if (teamIds.length > 0) {
      const teams = await prisma.team.findMany({
        where: { id: { in: teamIds }, workspaceId: currentUser.workspaceId },
        select: { id: true },
      });
      if (teams.length !== teamIds.length) {
        return errorResponse("Some of those teams are not in this workspace", 400);
      }
    }

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });

    if (existingUser) {
      return errorResponse("User with this email already exists", 409);
    }

    // Generate secure random password
    const generatedPassword = crypto.randomBytes(8).toString("hex");
    const passwordHash = await bcrypt.hash(generatedPassword, 10);

    // Create user and connect to teams
    const newUser = await prisma.user.create({
      data: {
        email,
        name,
        passwordHash,
        // Legacy field: some routes still read role === "admin", so it follows the workspace role.
        role: legacyRoleFor(role.permissions),
        roleId: roleId,
        workspaceId: currentUser.workspaceId,
        teams: teamIds.length > 0 ? {
          connect: teamIds.map(id => ({ id }))
        } : undefined,
      },
      include: { workspaceRole: true, teams: true },
    });
    // Keep each team's stored member count in step with its real list (as /api/teams/:id/members does).
    for (const teamId of teamIds) {
      await prisma.team.update({ where: { id: teamId }, data: { members: { increment: 1 } } });
    }

    // Same base URL rule as the password-reset email. Everything a person typed is escaped.
    const html = inviteEmailHtml({ name, temporaryPassword: generatedPassword, loginUrl: appUrl("/login") });

    // Use the real result. sendEmail returns { success: false } when the email could not go out.
    let emailSent = false;
    try {
      const emailResult = await sendEmail(email, "You've been invited to Corely", html);
      emailSent = emailResult.success;
    } catch (err) {
      console.error("Invite email failed:", err);
    }

    await writeAuditLog(currentUser.workspaceId, currentUser.id, "member_invited", {
      memberId: newUser.id,
      memberEmail: newUser.email,
      role: role.name,
      emailSent,
    });

    // Create a broadcast notification for the workspace that a new member joined
    await createNotification({
      workspaceId: currentUser.workspaceId,
      title: "New Team Member",
      message: `${name} has been invited to join the workspace.`,
      iconType: "UserPlus"
    });

    return successResponse({
      user: {
        id: newUser.id,
        email: newUser.email,
        name: newUser.name,
        roleId: newUser.roleId,
        roleName: newUser.workspaceRole?.name,
        teams: newUser.teams.map(t => t.name),
      },
      emailSent,
      // Only send the temporary password back when the person has no other way to get it
      // (the email failed), or in local development. The UI shows it once.
      temporaryPassword: !emailSent || process.env.NODE_ENV !== "production" ? generatedPassword : null,
    });

  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("Onboarding error:", error);
    return errorResponse("Internal server error", 500);
  }
}

export async function GET() {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    
    const users = await prisma.user.findMany({
      where: { workspaceId: currentUser.workspaceId },
      include: { workspaceRole: true },
      orderBy: { createdAt: "desc" },
    });

    const members = users.map(user => ({
      id: user.id,
      name: user.name || "Unknown",
      email: user.email,
      role: user.workspaceRole?.name || user.role || "Member",
      joinedAt: new Date(user.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      initials: (user.name || user.email).slice(0, 2).toUpperCase(),
    }));

    return successResponse({ members });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET members error:", error);
    return errorResponse("Internal server error", 500);
  }
}
