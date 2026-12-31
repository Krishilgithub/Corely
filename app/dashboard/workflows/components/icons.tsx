import {
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  LifeBuoy,
  TrendingUp,
  Calendar,
  CheckCircle2,
  Clock,
  Cloud,
  DollarSign,
  FileText,
  Filter,
  GitBranch,
  Globe,
  Sparkles,
  Split,
  GitPullRequest,
  Headphones,
  LayoutGrid,
  LineChart,
  Mail,
  MessageSquare,
  PlayCircle,
  Users,
  Video,
  Zap,
} from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";

const ICONS = {
  GitBranch,
  GitPullRequest,
  Mail,
  MessageSquare,
  FileText,
  Calendar,
  Bell,
  Users,
  LineChart,
  Sparkles,
  BookOpen,
  AlertTriangle,
  TrendingUp,
  BarChart3,
  LifeBuoy,
  // Older definitions may use these.
  Video,
  Cloud,
  Headphones,
  DollarSign,
  Zap,
  Clock,
  PlayCircle,
  CheckCircle2,
  LayoutGrid,
  Filter,
} as const;

/** Icons a person can pick for a workflow. */
export const ICON_OPTIONS: Array<{ value: keyof typeof ICONS; label: string }> = [
  { value: "GitBranch", label: "Workflow" },
  { value: "MessageSquare", label: "Message" },
  { value: "Mail", label: "Email" },
  { value: "FileText", label: "Document" },
  { value: "GitPullRequest", label: "Pull request" },
  { value: "Calendar", label: "Calendar" },
  { value: "Bell", label: "Reminder" },
  { value: "Users", label: "Team" },
  { value: "LineChart", label: "Report" },
  { value: "Sparkles", label: "Brief" },
  { value: "BookOpen", label: "Log" },
  { value: "AlertTriangle", label: "Alert" },
  { value: "TrendingUp", label: "Sales" },
  { value: "BarChart3", label: "Chart" },
  { value: "LifeBuoy", label: "Support" },
];

/** Icon for a stored icon name. Unknown names fall back to the workflow icon. */
export function WorkflowIcon({ name, size = 16 }: { name: string; size?: number }) {
  const Icon = ICONS[name as keyof typeof ICONS] ?? GitBranch;
  return <Icon size={size} aria-hidden="true" />;
}

/** Providers whose steps use a built-in glyph instead of a tool logo. */
const BUILT_IN = {
  corely: { Icon: Sparkles, label: "Noviant" },
  email: { Icon: Mail, label: "Email" },
  http: { Icon: Globe, label: "HTTP request" },
  condition: { Icon: Split, label: "Condition" },
} as const;

/** The provider part of a step type: "slack.post_message" → "slack", "condition" → "condition". */
export function stepProvider(type: string): string {
  return type.split(".")[0] || type;
}

/** Small tile for a workflow step: the tool's logo, or a glyph for Noviant, email, HTTP and conditions. */
export function StepGlyph({ type, size = 24 }: { type: string; size?: number }) {
  const provider = stepProvider(type);
  const builtIn = BUILT_IN[provider as keyof typeof BUILT_IN];
  if (!builtIn) return <SourceLogo type={provider} size={Math.round(size * 0.55)} tileSize={size} />;
  const { Icon, label } = builtIn;
  return (
    <span className="wf-glyph" data-provider={provider} style={{ width: size, height: size }} title={label}>
      <Icon size={Math.round(size * 0.55)} aria-hidden="true" />
    </span>
  );
}
