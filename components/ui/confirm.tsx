"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Dialog } from "./dialog";

export interface ConfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  /** Label of the confirming button, e.g. "Delete source". Name the action, not "OK". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" styles the confirm button as destructive. */
  tone?: "danger" | "default";
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * Mount once (the dashboard layout does). Then any client component can call
 *   const confirm = useConfirm();
 *   if (!(await confirm({ title: "Delete this memory?", tone: "danger", confirmLabel: "Delete" }))) return;
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>((opts) => {
    resolver.current?.(false);
    setOptions(opts);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const settle = (value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOptions(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={options !== null}
        onClose={() => settle(false)}
        title={options?.title ?? ""}
        description={options?.description}
        size="sm"
        initialFocus="[data-confirm-cancel]"
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" data-confirm-cancel onClick={() => settle(false)}>
              {options?.cancelLabel ?? "Cancel"}
            </button>
            <button
              type="button"
              className={options?.tone === "danger" ? "ui-btn ui-btn--danger-solid" : "ui-btn ui-btn--primary"}
              onClick={() => settle(true)}
            >
              {options?.confirmLabel ?? "Confirm"}
            </button>
          </>
        }
      />
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    // Outside the provider (e.g. a page rendered on its own): fall back to "no".
    return async () => false;
  }
  return ctx;
}
