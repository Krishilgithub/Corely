import { NextRequest } from 'next/server';
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { hasPermission, Permissions } from "@/lib/rbac";
import { z } from "zod";
import { writeAuditLog } from "@/app/api/workspace/members/helpers";

export const dynamic = 'force-dynamic';

const settingsSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100).optional(),
  preferences: z.record(z.string(), z.unknown()).optional(),
  workspaceSettings: z.record(z.string(), z.unknown()).optional(),
  // An https image address for the profile picture, or "" to remove it.
  avatarUrl: z
    .union([
      z.literal(""),
      z.string().trim().max(2048, "That image address is too long").url("Enter a full image address starting with https://")
        .refine((v) => v.startsWith("https://"), "The image address must start with https://"),
    ])
    .optional(),
  workspaceName: z.string().trim().min(1, "Workspace name is required").max(100, "Keep the workspace name under 100 characters").optional(),
  workspaceSlug: z
    .string()
    .trim()
    .min(2, "The slug needs at least 2 characters")
    .max(48, "Keep the slug under 48 characters")
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens only")
    .optional(),
});

export async function GET() {
  try {
    const { user, workspace } = await auth();

    return successResponse({
      name: user.name,
      email: user.email,
      avatarUrl: user.avatarUrl,
      preferences: user.preferences,
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        plan: workspace.plan,
        logoUrl: workspace.logoUrl,
        settings: workspace.settings
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/settings error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { user, workspace } = await auth();
    
    const body = await req.json();
    const result = settingsSchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid payload", 400);
    }

    const { name, preferences, avatarUrl, workspaceName, workspaceSlug } = result.data;
    // Sign-in policy has its own route with its own checks (PATCH /api/settings/security).
    let workspaceSettings = result.data.workspaceSettings;
    if (workspaceSettings && "requireMfa" in workspaceSettings) {
      const rest = { ...workspaceSettings };
      delete rest.requireMfa;
      workspaceSettings = Object.keys(rest).length ? rest : undefined;
    }

    // Workspace changes need admin rights. Check before writing anything.
    const touchesWorkspace = Boolean(workspaceSettings || workspaceName || workspaceSlug);
    if (touchesWorkspace) {
      const canManageWorkspace = user.role === "admin" || hasPermission(user.workspaceRole?.permissions, Permissions.TEAMS_MANAGE);
      if (!canManageWorkspace) {
        return errorResponse("Only workspace admins can change workspace settings", 403);
      }
      if (workspaceSlug && workspaceSlug !== workspace.slug) {
        const taken = await prisma.workspace.findFirst({ where: { slug: workspaceSlug, NOT: { id: workspace.id } }, select: { id: true } });
        if (taken) return errorResponse("That slug is already taken. Try another one.", 409);
      }
    }

    // Update the user's own name, picture and preferences if provided
    if (name || preferences || avatarUrl !== undefined) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(name ? { name } : {}),
          ...(avatarUrl !== undefined ? { avatarUrl: avatarUrl || null } : {}),
          ...(preferences ? {
            preferences: {
              ...(typeof user.preferences === 'object' && user.preferences !== null ? user.preferences : {}),
              ...preferences
            } as Prisma.InputJsonValue
          } : {}),
        }
      });
    }

    // Update Workspace settings if provided. Only admins (or roles that can
    // manage teams) may change settings that affect the whole workspace.
    if (touchesWorkspace) {
      const workspaceUpdateData: Record<string, unknown> = {};
      
      if (workspaceSettings) {
        workspaceUpdateData.settings = {
          ...(typeof workspace.settings === 'object' && workspace.settings !== null ? workspace.settings : {}),
          ...workspaceSettings
        } as Prisma.InputJsonValue;
      }
      
      if (workspaceName) workspaceUpdateData.name = workspaceName;
      if (workspaceSlug) workspaceUpdateData.slug = workspaceSlug;

      await prisma.workspace.update({
        where: { id: workspace.id },
        data: workspaceUpdateData
      });

      await writeAuditLog(workspace.id, user.id, "workspace_settings_updated", {
        ...(workspaceName && workspaceName !== workspace.name ? { fromName: workspace.name, toName: workspaceName } : {}),
        ...(workspaceSlug && workspaceSlug !== workspace.slug ? { fromSlug: workspace.slug, toSlug: workspaceSlug } : {}),
        ...(workspaceSettings ? { settings: Object.keys(workspaceSettings) } : {}),
      });
    }

    return successResponse({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return errorResponse("That slug is already taken. Try another one.", 409);
    }
    console.error("PATCH /api/settings error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
