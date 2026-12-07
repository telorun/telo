import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Loader2, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { indexedDbDesktopKeyStore } from "../control-plane/desktop-key-store";
import {
  ADD_CONTROL_PLANE_PREFILL,
  CONTROL_PLANES_CHANGED,
  desktopShell,
  signInThroughShell,
  type ControlPlanesChanged,
  type InspectedControlPlane,
} from "../control-plane/desktop-control-planes";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";

type Step =
  | { kind: "address"; problem: string | null }
  | { kind: "inspecting" }
  | { kind: "confirm"; found: InspectedControlPlane; problem: string | null }
  | { kind: "signing-in"; found: InspectedControlPlane }
  | { kind: "done"; title: string };

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The desktop shell's Add a server window (a control plane): an address
 * (filled in when a workspace named one, or to sign in to a listed one again),
 * then — only once the user goes on — its name, the fingerprint of a private
 * CA to pin, and the sign-in in the system browser. Nothing is sent to the
 * address before Continue.
 */
export function AddControlPlaneWindow() {
  const [keys] = useState(() => indexedDbDesktopKeyStore());
  const [address, setAddress] = useState("");
  const [title, setTitle] = useState("");
  const [caChecked, setCaChecked] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "address", problem: null });

  const fill = useCallback((prefill: string | null) => {
    if (prefill === null) return;
    setAddress(prefill);
    setStep({ kind: "address", problem: null });
  }, []);

  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    desktopShell.prefill().then(
      (prefill) => live && fill(prefill),
      (err: unknown) => live && setStep({ kind: "address", problem: message(err) }),
    );
    listen<string | null>(ADD_CONTROL_PLANE_PREFILL, (event) => fill(event.payload)).then(
      (stop) => (live ? (unlisten = stop) : stop()),
      (err: unknown) => live && setStep({ kind: "address", problem: message(err) }),
    );
    return () => {
      live = false;
      unlisten?.();
    };
  }, [fill]);

  const inspect = async () => {
    setStep({ kind: "inspecting" });
    try {
      const found = await desktopShell.inspect(address);
      const listed = (await desktopShell.list()).find((entry) => entry.address === found.address);
      setTitle(listed?.title ?? found.name);
      setCaChecked(false);
      setStep({ kind: "confirm", found, problem: null });
    } catch (err) {
      setStep({ kind: "address", problem: message(err) });
    }
  };

  const signIn = async (found: InspectedControlPlane) => {
    setStep({ kind: "signing-in", found });
    try {
      await signInThroughShell({ address: found.address, title: title.trim(), ca: found.ca }, keys);
      // The key is kept before the editor hears of the sign-in, so it never signs with the one before.
      await emit<ControlPlanesChanged>(CONTROL_PLANES_CHANGED, { signedIn: found.address });
      setStep({ kind: "done", title: title.trim() });
    } catch (err) {
      setStep({ kind: "confirm", found, problem: message(err) });
    }
  };

  return (
    <div className="flex h-screen flex-col gap-4 bg-background p-6 text-sm text-foreground">
      <h1 className="text-base font-semibold">Add a server</h1>

      {(step.kind === "address" || step.kind === "inspecting") && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void inspect();
          }}
        >
          <label className="flex flex-col gap-1" htmlFor="control-plane-address">
            <span className="text-xs font-medium text-muted-foreground">Server address</span>
            <Input
              id="control-plane-address"
              value={address}
              placeholder="https://telo.example.com"
              onChange={(event) => setAddress(event.target.value)}
              disabled={step.kind === "inspecting"}
              autoFocus
            />
          </label>
          <p className="text-xs text-muted-foreground">Studio asks this address nothing until you continue.</p>
          {step.kind === "address" && step.problem && <p className="whitespace-pre-wrap text-destructive">{step.problem}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={address.trim() === "" || step.kind === "inspecting"}>
              {step.kind === "inspecting" && <Loader2 className="animate-spin" />}
              Continue
            </Button>
          </div>
        </form>
      )}

      {(step.kind === "confirm" || step.kind === "signing-in") && (
        <div className="flex flex-col gap-3">
          <p className="font-mono text-xs text-muted-foreground">{step.found.address}</p>
          <label className="flex flex-col gap-1" htmlFor="control-plane-title">
            <span className="text-xs font-medium text-muted-foreground">Name in Studio</span>
            <Input
              id="control-plane-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={step.kind === "signing-in"}
            />
          </label>
          {step.found.ca !== null && (
            <div className="flex flex-col gap-2 rounded border border-amber-300 p-3 dark:border-amber-700">
              <p className="flex items-center gap-2 font-medium">
                <ShieldAlert className="size-4 text-amber-600" /> A private CA vouches for this server
              </p>
              <p className="text-xs text-muted-foreground">
                Compare this SHA-256 fingerprint with the one its administrator gave you. Studio will trust this CA for
                this server alone, and for nothing else.
              </p>
              <code className="break-all rounded bg-muted p-2 text-xs">{step.found.ca}</code>
              <label className="flex items-center gap-2 text-xs" htmlFor="control-plane-ca-checked">
                <Checkbox
                  id="control-plane-ca-checked"
                  checked={caChecked}
                  onCheckedChange={(checked) => setCaChecked(checked === true)}
                  disabled={step.kind === "signing-in"}
                />
                The fingerprint matches
              </label>
            </div>
          )}
          {step.kind === "signing-in" && (
            <p className="text-muted-foreground">Finish signing in to {title.trim()} in your browser…</p>
          )}
          {step.kind === "confirm" && step.problem && <p className="whitespace-pre-wrap text-destructive">{step.problem}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setStep({ kind: "address", problem: null })} disabled={step.kind === "signing-in"}>
              Back
            </Button>
            <Button
              onClick={() => void signIn(step.found)}
              disabled={step.kind === "signing-in" || title.trim() === "" || (step.found.ca !== null && !caChecked)}
            >
              {step.kind === "signing-in" && <Loader2 className="animate-spin" />}
              Sign in
            </Button>
          </div>
        </div>
      )}

      {step.kind === "done" && (
        <div className="flex flex-col gap-3">
          <p>Signed in to {step.title}. Choose it under Run on in the workspace menu to run a workspace there.</p>
          <div className="flex justify-end">
            <Button
              onClick={() =>
                getCurrentWindow()
                  .close()
                  .catch((err: unknown) => setStep({ kind: "address", problem: message(err) }))
              }
            >
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
