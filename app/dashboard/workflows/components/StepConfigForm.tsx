"use client";

import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/feedback";
import type { JsonSchema } from "./types";

/**
 * A form generated from an action's input JSON Schema (zod → JSON Schema on the server).
 * Every text field accepts `{{ }}` templates; numbers typed as templates are kept as text and
 * checked when the step runs.
 */
export function StepConfigForm({
  idPrefix,
  schema,
  value,
  onChange,
  workflowOptions,
  disabled,
}: {
  idPrefix: string;
  schema: JsonSchema;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  workflowOptions?: Array<{ value: string; label: string }>;
  disabled?: boolean;
}) {
  const props = Object.entries(schema.properties ?? {});
  const required = new Set(schema.required ?? []);
  const set = (key: string, v: unknown) => {
    const next = { ...value };
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    onChange(next);
  };

  if (props.length === 0) return <p className="type-caption">This step has no settings.</p>;

  return (
    <div className="wfb-fields">
      {props.map(([key, prop]) => {
        const id = `${idPrefix}-${key}`;
        const label = prop.title ?? key;
        const optional = !required.has(key) || prop.default !== undefined;
        const current = value[key];
        const enumValues = prop.enum ?? prop.anyOf?.flatMap((a) => a.enum ?? []) ?? [];
        const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
        let control: React.ReactNode;

        if (key === "workflowId" && workflowOptions) {
          control = (
            <Select id={id} value={typeof current === "string" ? current : ""} onChange={(v) => set(key, v)} options={workflowOptions} placeholder="Choose a workflow" disabled={disabled} />
          );
        } else if (enumValues.length > 0) {
          control = (
            <Select
              id={id}
              value={String(current ?? prop.default ?? "")}
              onChange={(v) => set(key, typeof enumValues[0] === "number" ? Number(v) : v)}
              options={enumValues.map((e) => ({ value: String(e), label: prop.labels?.[String(e)] ?? String(e).replace(/_/g, " ") }))}
              disabled={disabled}
            />
          );
        } else if (type === "boolean") {
          control = (
            <Switch id={id} checked={Boolean(current ?? prop.default ?? false)} onCheckedChange={(v) => set(key, v)} label={label} disabled={disabled} />
          );
        } else if (type === "object") {
          const text =
            current && typeof current === "object"
              ? Object.entries(current as Record<string, unknown>).map(([k, v]) => `${k}=${String(v)}`).join("\n")
              : "";
          control = (
            <textarea
              id={id}
              className="ui-input wfb-mono"
              rows={3}
              placeholder="name=value, one per line"
              defaultValue={text}
              disabled={disabled}
              onBlur={(e) => {
                const obj: Record<string, string> = {};
                for (const line of e.target.value.split("\n")) {
                  const i = line.indexOf("=");
                  if (i > 0) obj[line.slice(0, i).trim()] = line.slice(i + 1).trim();
                }
                set(key, Object.keys(obj).length ? obj : undefined);
              }}
            />
          );
        } else {
          const text = Array.isArray(current) ? current.join(", ") : current === undefined || current === null ? "" : String(current);
          const multiline = prop.widget === "textarea";
          const numeric = type === "number" || type === "integer";
          const commit = (raw: string) => {
            if (type === "array") {
              set(key, raw.includes("{{") ? raw : raw.split(",").map((s) => s.trim()).filter(Boolean));
            } else if (numeric && raw.trim() !== "" && /^-?\d+(\.\d+)?$/.test(raw.trim())) {
              set(key, Number(raw));
            } else {
              set(key, raw);
            }
          };
          control = multiline ? (
            <textarea id={id} className="ui-input" rows={4} value={text} disabled={disabled} placeholder={prop.description} onChange={(e) => commit(e.target.value)} />
          ) : (
            <input
              id={id}
              type="text"
              inputMode={numeric ? "numeric" : undefined}
              className="ui-input"
              value={text}
              disabled={disabled}
              placeholder={prop.default !== undefined ? String(prop.default) : undefined}
              onChange={(e) => commit(e.target.value)}
            />
          );
        }

        return (
          <div key={key} className={`wf-form-group${type === "boolean" ? " wfb-field--inline" : ""}`}>
            <label className="wf-form-label" htmlFor={id}>
              {label} {optional && <span className="wf-form-optional">(optional)</span>}
            </label>
            {control}
            {prop.description && prop.widget !== "textarea" && type !== "boolean" && <span className="wf-form-hint">{prop.description}</span>}
          </div>
        );
      })}
    </div>
  );
}
