import { SourceLogo } from "@/components/ui/source-logo";
import { MODE_LABEL, type AgentTool } from "@/lib/preview/agents";
import { connectorFor } from "../../sources/components/catalog";

export function connectorName(type: string): string {
  return connectorFor(type)?.name ?? type.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** A row of tool logos, e.g. the sources an agent reads. */
export function LogoRow({ types, size = 16, max = 4 }: { types: string[]; size?: number; max?: number }) {
  const shown = types.slice(0, max);
  const rest = types.length - shown.length;
  return (
    <span className="agx-logos" aria-label={types.map(connectorName).join(", ")}>
      {shown.map((t) => (
        <span key={t} className="agx-logos__item" title={connectorName(t)}>
          <SourceLogo type={t} size={size - 4} tileSize={size + 6} />
        </span>
      ))}
      {rest > 0 && <span className="agx-logos__more">+{rest}</span>}
    </span>
  );
}

/** What an agent may do in each tool, with its mode: allowed, ask first or read only. */
export function ToolModes({ tools }: { tools: AgentTool[] }) {
  return (
    <ul className="agx-tools">
      {tools.map((t) => (
        <li key={`${t.connector}-${t.label}`} className="agx-tools__row">
          <SourceLogo type={t.connector} size={14} tileSize={24} />
          <span className="agx-tools__label">
            <span className="agx-tools__name">{connectorName(t.connector)}</span>
            <span className="agx-tools__what">{t.label}</span>
          </span>
          <span className="agx-mode" data-mode={t.mode}>
            {MODE_LABEL[t.mode]}
          </span>
        </li>
      ))}
    </ul>
  );
}
