import { LogIn, Server, TriangleAlert } from "lucide-react";
import type { WorkspaceControlPlane } from "../control-plane/workspace-control-planes";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

export interface ControlPlaneAccountProps {
  /** The open workspace's control plane (with none open, the build's
   *  default); null where there is no account to show — Edit only, or This
   *  computer, which signs itself in. */
  controlPlane: WorkspaceControlPlane | null;
  /** Why the page's server could not be used at all. */
  problem: string | null;
}

/** The top bar's one account control: **Sign In** while the workspace's
 *  control plane is signed out, its account menu (its name, Sign out) once
 *  signed in, and why a sign-in or sign-out did not complete. */
export function ControlPlaneAccountControl({ controlPlane, problem: unusable }: ControlPlaneAccountProps) {
  if (!controlPlane) {
    if (!unusable) return null;
    return (
      <Button variant="ghost" size="icon-sm" data-tooltip={unusable} aria-label="Sign-in unavailable">
        <TriangleAlert className="text-amber-600" />
      </Button>
    );
  }
  const { name, problem, busy, signedIn } = controlPlane;
  if (signedIn === undefined) return null;
  if (!signedIn) {
    if (!controlPlane.signIn) return null;
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={controlPlane.signIn}
        disabled={busy}
        data-tooltip={problem ?? `Sign in to ${name}`}
      >
        {problem ? <TriangleAlert className="text-amber-600" /> : <LogIn />}
        {busy ? "Signing in…" : "Sign In"}
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" data-tooltip={problem ?? `Signed in to ${name}`} aria-label={`${name} account`}>
          {problem ? <TriangleAlert className="text-amber-600" /> : <Server />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="truncate">{name}</span>
          {controlPlane.address && (
            <span className="truncate font-mono text-[10px] font-normal text-muted-foreground">{controlPlane.address}</span>
          )}
          {problem && <span className="whitespace-normal text-xs font-normal text-amber-700 dark:text-amber-400">{problem}</span>}
        </DropdownMenuLabel>
        {controlPlane.signOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={controlPlane.signOut}>Sign out</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
