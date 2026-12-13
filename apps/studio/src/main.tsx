import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@radix-ui/themes/styles.css";
import "react-complex-tree/lib/style-modern.css";
import "streamdown/styles.css";
import "./app/globals.css";

import { Theme } from "@radix-ui/themes";
import { isTauri } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { Toaster } from "./components/ui/sonner";
import { TooltipLayer } from "./components/ui/tooltip-layer";
import { AddControlPlaneWindow } from "./components/AddControlPlaneWindow";
import { setPinnedTransports } from "./control-plane/control-plane-transport";
import { ADD_CONTROL_PLANE_HASH, desktopShell } from "./control-plane/desktop-control-planes";
import { desktopPinnedTransports } from "./control-plane/shell-transport";
import { Editor } from "./components/Editor";
import { RegionErrorBoundary } from "./components/RegionErrorBoundary";
import { RunProvider } from "./run";
import { AgentProvider } from "./agent";
import { CloudProvider } from "./cloud/context";
import { ControlPlaneProvider } from "./control-plane/context";
import { installExternalLinkHandler } from "./external-link";
import { migrateLegacyStorageKeys } from "./storage-key-migration";
import { ColorModeProvider, useColorMode } from "./theme/color-mode";

// The desktop shell's Add control plane window is this page at its own hash: it renders that alone.
const addControlPlaneWindow = window.location.hash === ADD_CONTROL_PLANE_HASH;

// Before anything reads localStorage — `ColorModeProvider` reads its key during
// the first render.
migrateLegacyStorageKeys();

// Before any control plane is dialled: one the shell pins to a private CA is
// reached through the shell's byte transport.
if (isTauri()) setPinnedTransports(desktopPinnedTransports(desktopShell.list));

// Before the first render, so no link can be clicked ahead of its handler. A
// no-op outside Tauri, where anchors already open on their own.
installExternalLinkHandler();

/** Bridges the editor's color mode into Radix's appearance so its themed
 *  primitives switch alongside the Tailwind `.dark` class. */
function ThemedApp() {
  const mode = useColorMode();
  return (
    <Theme appearance={mode}>
      <RunProvider>
        <AgentProvider>
          <ControlPlaneProvider>
            <CloudProvider>
              <Editor />
            </CloudProvider>
          </ControlPlaneProvider>
        </AgentProvider>
      </RunProvider>
      {/* Mounted beside the app, not inside it: `toast()` is called from
          contexts (the run provider) that render no UI of their own. */}
      <Toaster position="bottom-right" />
      <TooltipLayer />
    </Theme>
  );
}

/** The Add control plane window, themed as the editor is. */
function ThemedAddControlPlaneWindow() {
  const mode = useColorMode();
  return (
    <Theme appearance={mode}>
      <AddControlPlaneWindow />
      <TooltipLayer />
    </Theme>
  );
}

createRoot(document.getElementById("root")!).render(
  // Outermost, so a failure no region contained still leaves a page that says
  // what happened instead of a blank one.
  <RegionErrorBoundary region={addControlPlaneWindow ? "window" : "editor"} className="h-screen">
    <ColorModeProvider>{addControlPlaneWindow ? <ThemedAddControlPlaneWindow /> : <ThemedApp />}</ColorModeProvider>
  </RegionErrorBoundary>,
);
