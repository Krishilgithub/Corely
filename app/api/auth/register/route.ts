import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { DefaultRoles } from "@/lib/rbac";
import { startSession } from "@/lib/session";
import { logAudit } from "@/lib/audit";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { captchaErrorResponse, captchaTokenFrom, verifyCaptcha } from "@/lib/captcha";

export const dynamic = "force-dynamic";

const registerSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  company: z.string().trim().min(1, "Company is required").max(200),
  email: z.string().email().max(320),
  // bcrypt only uses the first 72 bytes; cap well above any real password.
  password: z.string().min(8, "Password must be at least 8 characters long").max(200),
});

export async function POST(request: NextRequest) {
  try {
    // New workspaces per IP: 10 an hour stops scripted sign-up floods.
    const limited = await rateLimit({ key: `register:ip:${clientIp(request.headers)}`, limit: 10, windowSec: 3600 });
    if (!limited.success) {
      return errorResponse("Too many sign-ups from this network. Try again in an hour.", 429);
    }

    const body = await request.json().catch(() => null);
    const result = registerSchema.safeParse(body);
    
    if (!result.success) {
      return errorResponse("Invalid input formatting", 400);
    }

    // Turnstile, when configured (lib/captcha.ts): checked before anything touches the database.
    const captcha = await verifyCaptcha(captchaTokenFrom(body), { action: "signup", ip: clientIp(request.headers) });
    if (!captcha.ok) return captchaErrorResponse(captcha);

    const { name, company, email, password } = result.data;
    
    // Emails are globally unique (one account, many workspaces). Someone who already has an
    // account creates more workspaces from the workspace switcher instead.
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });

    if (existingUser) {
      return errorResponse("Account with this email already exists", 409);
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Generate a unique slug for the workspace based on the company name
    const baseSlug = company.toLowerCase().replace(/[^a-z0-9]/g, '-');
    const slug = `${baseSlug}-${Date.now().toString().slice(-6)}`;

    // Create Workspace and User in a transaction
    const user = await prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: company,
          slug: slug,
          plan: "trial", // Initial trial plan
        },
      });

      // Seed roles
      const rolesData = Object.values(DefaultRoles).map((role) => ({
        workspaceId: workspace.id,
        name: role.name,
        description: role.description,
        permissions: role.permissions,
      }));

      await tx.workspaceRole.createMany({
        data: rolesData,
      });

      const adminRole = await tx.workspaceRole.findFirst({
        where: { workspaceId: workspace.id, name: DefaultRoles.ADMIN.name },
      });

      const newUser = await tx.user.create({
        data: {
          email,
          name,
          passwordHash,
          role: "admin",
          roleId: adminRole?.id,
          workspaceId: workspace.id,
          passwordChangedAt: new Date(),
          lastLoginAt: new Date(),
          // ENT-31: every user is a member of their workspaces through a Membership row.
          memberships: { create: { workspaceId: workspace.id, roleId: adminRole?.id ?? null, status: "active" } },
        },
        include: { workspace: true, workspaceRole: true },
      });

      return newUser;
    });

    await startSession(user, request.headers);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "auth.register",
      details: "Created the account and the workspace",
      targetType: "workspace",
      targetId: user.workspaceId,
      request,
    });

    return successResponse({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        roleId: user.roleId,
        roleName: user.workspaceRole?.name || (user.role === "admin" ? "Admin" : "Member"),
        permissions: user.workspaceRole?.permissions || [],
      },
      workspace: user.workspace,
    });
  } catch (error) {
    console.error("Registration error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
