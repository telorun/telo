/// <reference types="vite/client" />

/** Where the telo engine studio ships is served, relative to the app's base
 *  URL — a name derived from the file's content (`vite-bundled-engine.ts`). */
declare module "virtual:telo-bundled-engine" {
  const engineFile: string;
  export default engineFile;
}

interface ImportMetaEnv {
  /** Under `vite dev`, the control plane the page edits on when neither
   *  `/config.json` nor the serving origin names one. */
  readonly VITE_TELO_CONTROL_PLANE_URL?: string;
}
