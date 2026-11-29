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

const onboardSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1, "Name is required"),
  roleId: z.string().uuid("Invalid Role ID"),
  teamIds: z.array(z.string().uuid()).optional(),
});

export async function POST(request: NextRequest) {
  try {
    // RBAC Check: Only users with TEAMS_MANAGE can onboard new members
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);

    const body = await request.json();
    const result = onboardSchema.safeParse(body);
    
    if (!result.success) {
      return errorResponse("Invalid input formatting", 400);
    }

    const { email, name, roleId, teamIds } = result.data;

    // Verify role belongs to this workspace
    const role = await prisma.workspaceRole.findUnique({
      where: { id: roleId },
    });

    if (!role || role.workspaceId !== currentUser.workspaceId) {
      return errorResponse("Invalid Role", 400);
    }

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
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
        teams: teamIds && teamIds.length > 0 ? {
          connect: teamIds.map(id => ({ id }))
        } : undefined,
      },
      include: { workspaceRole: true, teams: true },
    });

    // Same base URL rule as the password-reset email.
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://corely-khaki.vercel.app";
    const html = `
      <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; border: 1px solid #e4e4e7; border-radius: 8px;">
        <h2 style="color: #ff6b00;">Welcome to Corely</h2>
        <p>Hi ${name},</p>
        <p>You have been invited to join your team's workspace on Corely.</p>
        <div style="background-color: #f4f4f5; padding: 15px; border-radius: 6px; margin: 20px 0;">
          <p style="margin: 0; font-size: 14px; color: #52525b;">Your temporary password is:</p>
          <p style="margin: 5px 0 0 0; font-size: 20px; font-weight: bold; letter-spacing: 2px;">${generatedPassword}</p>
        </div>
        <p>Please login and change your password as soon as possible.</p>
        <a href="${baseUrl}/login" style="display: inline-block; background-color: #ff6b00; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; margin-top: 10px;">Login to Corely</a>
      </div>
    `;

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
    console.error("Onboarding error:", error);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse(error.message, 403);
    }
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
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET members error:", error);
    return errorResponse("Internal server error", 500);
  }
}
