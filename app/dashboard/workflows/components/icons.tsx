import {
  Bell,
  Calendar,
  CheckCircle2,
  Clock,
  Cloud,
  DollarSign,
  FileText,
  Filter,
  GitBranch,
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
];

/** Icon for a stored icon name. Unknown names fall back to the workflow icon. */
export function WorkflowIcon({ name, size = 16 }: { name: string; size?: number }) {
  const Icon = ICONS[name as keyof typeof ICONS] ?? GitBranch;
  return <Icon size={size} aria-hidden="true" />;
}
