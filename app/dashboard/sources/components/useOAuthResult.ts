"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { connectorFor, oauthErrorMessage, providerKey, providerName, type OAuthErrorMessage } from "./catalog";

const RESULT_PARAMS = ["connected", "success", "error", "provider", "sourceId"];

/**
 * Codes the connect routes and callbacks add in Wave 2, before the catalog lists them:
 *   forbidden   the person lacks the permission to connect sources (sources:write)
 *   plan_limit  the workspace's plan allows no more sources (lib/billing/limits.ts)
 * Anything else goes to the catalog's oauthErrorMessage.
 */
export function connectErrorMessage(code: string, provider: string | null): OAuthErrorMessage {
  const name = providerName(provider);
  if (code === "forbidden") {
    return {
      title: `You can't connect ${name}`,
      description:
        "Your role doesn't allow connecting sources in this workspace. Ask a workspace admin to connect it or to give your role the “Connect and manage sources” permission.",
    };
  }
  if (code === "plan_limit") {
    return {
      title: `${name} wasn't connected: plan limit reached`,
      description:
        "This workspace already has as many sources as its plan allows. An admin can upgrade in Settings → Billing, or disconnect a source you no longer need.",
    };
  }
  return oauthErrorMessage(code, provider);
}

/** Retrying the same connect cannot fix these. */
const NOT_RETRYABLE = new Set(["not_configured", "user_not_found", "forbidden", "plan_limit", "admin_consent_required"]);

/**
 * Reads the result an OAuth callback put in the URL
 * (?connected=<provider>[&sourceId=…] or ?error=<code>&provider=<provider>),
 * reports it once, then removes those params from the address bar.
 */
export function useOAuthResult(onConnected: (provider: string, sourceId: string | null) => void) {
  const router = useRouter();
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    const params = new URLSearchParams(window.location.search);
    let connected = params.get("connected");
    // Older callbacks sent ?success=slack_connected.
    const legacy = params.get("success");
    if (!connected && legacy?.endsWith("_connected")) connected = legacy.slice(0, -"_connected".length);
    const error = params.get("error");
    if (!connected && !error) return;
    handled.current = true;

    if (connected) {
      onConnected(providerKey(connected), params.get("sourceId"));
    } else if (error) {
      const provider = providerKey(params.get("provider"));
      const { title, description, action: next } = connectErrorMessage(error, provider);
      const connector = connectorFor(provider);
      // Retrying cannot fix a server without credentials, a mismatched session, a missing
      // permission, a full plan or a tenant that needs its admin's approval.
      const retryable = connector && !NOT_RETRYABLE.has(error);
      toast.error(title, {
        description,
        duration: next ? 20000 : 12000,
        action: next
          ? {
              label: next.label,
              onClick: () => {
                window.location.href = next.href;
              },
            }
          : retryable
          ? {
              label: "Try again",
              onClick: () => {
                window.location.href = connector.connectPath;
              },
            }
          : error === "plan_limit"
          ? {
              label: "View plans",
              onClick: () => {
                window.location.href = "/dashboard/settings/billing";
              },
            }
          : undefined,
      });
    }

    RESULT_PARAMS.forEach((k) => params.delete(k));
    const rest = params.toString();
    router.replace(`${window.location.pathname}${rest ? `?${rest}` : ""}`, { scroll: false });
  }, [router, onConnected]);
}
