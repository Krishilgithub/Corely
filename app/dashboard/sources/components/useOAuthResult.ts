"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { connectorFor, oauthErrorMessage, providerKey } from "./catalog";

const RESULT_PARAMS = ["connected", "success", "error", "provider", "sourceId"];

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
      const { title, description } = oauthErrorMessage(error, provider);
      const connector = connectorFor(provider);
      // Retrying cannot fix a server without credentials or a mismatched session.
      const retryable = connector && error !== "not_configured" && error !== "user_not_found";
      toast.error(title, {
        description,
        duration: 12000,
        action: retryable
          ? {
              label: "Try again",
              onClick: () => {
                window.location.href = connector.connectPath;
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
