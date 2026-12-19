import {
  Box,
  Cable,
  Inbox,
  Play,
  Plug,
  Puzzle,
  Server,
  Shapes,
  Sigma,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { shortRole } from "@/module-ref";

/** The lifecycle roles are a closed set, so each can have a glyph. An unknown
 *  one — a hub ahead of this app — falls back to a plain box. */
const ROLES: Record<string, { icon: LucideIcon; label: string; plural: string }> = {
  "Telo.Service": { icon: Server, label: "Service", plural: "Services" },
  "Telo.Task": { icon: Play, label: "Task", plural: "Tasks" },
  "Telo.Operation": { icon: Zap, label: "Operation", plural: "Operations" },
  "Telo.Provider": { icon: Plug, label: "Provider", plural: "Providers" },
  "Telo.Mount": { icon: Cable, label: "Mount", plural: "Mounts" },
  "Telo.Sink": { icon: Inbox, label: "Sink", plural: "Sinks" },
  "Telo.Type": { icon: Shapes, label: "Type", plural: "Types" },
  "Telo.Callable": { icon: Sigma, label: "Function", plural: "Functions" },
};

const CONTRACT = { icon: Puzzle, label: "Contract", plural: "Contracts" };

/** How a kind's role reads: a contract (an abstract kind others implement) or
 *  its role. */
export function roleOf(kind: { role: string | null; abstract?: boolean }) {
  if (kind.abstract) return CONTRACT;
  if (!kind.role) return { icon: Box, label: "Kind", plural: "Kinds" };
  const label = shortRole(kind.role);
  return ROLES[kind.role] ?? { icon: Box, label, plural: label };
}

export function RoleLabel({
  kind,
  className,
}: {
  kind: { role: string | null; abstract?: boolean };
  className?: string;
}) {
  const { icon: Icon, label } = roleOf(kind);
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <Icon className="size-3.5" aria-hidden />
      {label}
    </span>
  );
}
