"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { safeNextPath } from "@/lib/safe-next";

interface User {
  id: string;
  name: string;
  email: string;
  role: string;
  roleId?: string;
  roleName?: string;
  permissions?: string[];
}

interface Workspace {
  id: string;
  name: string;
  slug: string;
  plan: string;
}

interface AuthContextType {
  user: User | null;
  workspaceId: string | null;
  workspace: Workspace | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, company: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  hasPermission: (permission: string) => boolean;
}

/** Thrown by login/register with a message that is safe to show on the page. */
export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0 };
  }
  let json: { data?: unknown; error?: unknown } | null = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return {
    ok: res.ok && !!json?.data,
    status: res.ok ? (json?.data ? res.status : 500) : res.status,
    data: json?.data,
    error: typeof json?.error === "string" ? json.error : undefined,
  };
}

/** Where to go after signing in: the page's safe `next` param, else the dashboard. */
export function postLoginPath(search: string): string {
  return safeNextPath(new URLSearchParams(search).get("next")) ?? "/dashboard";
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    // Check for existing session via API
    const checkSession = async () => {
      try {
        const res = await fetch("/api/users/me");
        if (res.ok) {
          const { data } = await res.json();
          setUser(data.user);
          setWorkspaceId(data.workspace?.id || null);
          setWorkspace(data.workspace || null);
        }
      } catch (err) {
        console.error("Failed to fetch session", err);
      } finally {
        setIsLoading(false);
      }
    };

    checkSession();
  }, []);

  useEffect(() => {
    // Redirect unauthenticated users from protected routes
    if (!isLoading && !user && pathname?.startsWith("/dashboard")) {
      const here = `${window.location.pathname}${window.location.search}`;
      router.push(`/login?next=${encodeURIComponent(here)}`);
    }
  }, [user, isLoading, pathname, router]);

  const applySession = (data: { user: User; workspace?: Workspace | null }) => {
    setUser(data.user);
    setWorkspaceId(data.workspace?.id || null);
    setWorkspace(data.workspace || null);
  };

  /**
   * Signs in. Throws an AuthError with a message the page can show inline;
   * never alerts. The password is required: there is no default.
   */
  const login = async (email: string, password: string) => {
    if (!email.trim() || !password) {
      throw new AuthError("Enter your email and password.");
    }
    const res = await postJson("/api/auth/login", { email: email.trim(), password });
    if (!res.ok) {
      throw new AuthError(
        res.status === 401 || res.status === 400
          ? "That email and password don't match. Check them and try again."
          : res.status === 429
            ? res.error || "Too many sign-in attempts. Wait 15 minutes and try again."
            : res.status === 403
              ? res.error || "This account has been deactivated. Ask a workspace admin to restore it."
              : res.status === 0
              ? "Couldn't reach Noviant. Check your connection and try again."
              : "Sign-in isn't working right now. Try again in a moment.",
        res.status
      );
    }
    applySession(res.data as { user: User; workspace?: Workspace | null });
    router.push(postLoginPath(window.location.search));
  };

  /** Creates the account and workspace. Throws an AuthError with an inline-ready message. */
  const register = async (name: string, company: string, email: string, password: string) => {
    const res = await postJson("/api/auth/register", { name, company, email: email.trim(), password });
    if (!res.ok) {
      throw new AuthError(
        res.status === 409
          ? "An account with this email already exists. Sign in instead, or reset your password."
          : res.status === 400
            ? "Check the form: every field is required and the password needs at least 8 characters."
            : res.status === 0
              ? "Couldn't reach Noviant. Check your connection and try again."
              : "We couldn't create your workspace right now. Try again in a moment.",
        res.status
      );
    }
    applySession(res.data as { user: User; workspace?: Workspace | null });
    router.push("/dashboard");
  };

  const logout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear the local session either way; the cookie expires on its own.
    }
    setUser(null);
    setWorkspaceId(null);
    setWorkspace(null);
    router.push("/login");
    router.refresh();
  };

  const hasPermission = (permission: string) => {
    // Admin override for legacy users
    if (user?.role === "admin" && !user?.roleId) return true;
    return user?.permissions?.includes(permission) || false;
  };

  return (
    <AuthContext.Provider value={{ user, workspaceId, workspace, isLoading, login, register, logout, hasPermission }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
