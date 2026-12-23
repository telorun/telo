import { operationController } from "./operation-controller.js";

/** What a browser host implements; normative in docs/host-contract.md. */
export {
  type PerformRequest,
  PLAYWRIGHT_HOST_ABI,
  type PlaywrightHost,
  resolvePlaywrightHost,
  type SessionOptions,
} from "./host-contract.js";
export { isSessionId, mintSessionId, SESSION_ID_PATTERN, sessionDigest } from "./session-id.js";
export * from "./operation-contract.js";
export * from "./playwright-error.js";

/** The session engine, for a host that runs browsers itself. */
export {
  type BrowserContext,
  type BrowserDriver,
  BrowserFailure,
  type BrowserFailureDetail,
  type DriverCall,
  type DriverInputs,
} from "./engine/browser-driver.js";
export type { ResolvedSessionOptions } from "./engine/session-options.js";
export { SessionEngine, type SessionEngineSettings } from "./engine/session-engine.js";
export { ENCRYPTION_KEY_BYTES } from "./engine/session-record.js";

export * as Session from "./session-controller.js";
export { CloseSession, OpenSession } from "./session-operation-controllers.js";
export * as RenderPage from "./render-page-controller.js";

export const Navigate = operationController("navigate");
export const NavigateBack = operationController("navigate-back");
export const Click = operationController("click");
export const Hover = operationController("hover");
export const Drag = operationController("drag");
export const Drop = operationController("drop");
export const TypeText = operationController("type-text");
export const PressKey = operationController("press-key");
export const FillForm = operationController("fill-form");
export const SelectOption = operationController("select-option");
export const UploadFiles = operationController("upload-files");
export const HandleDialog = operationController("handle-dialog");
export const ResizeViewport = operationController("resize-viewport");
export const EmulateMedia = operationController("emulate-media");
export const Evaluate = operationController("evaluate");
export const RunCode = operationController("run-code");
export const WaitFor = operationController("wait-for");
export const OpenTab = operationController("open-tab");
export const CloseTab = operationController("close-tab");
export const SelectTab = operationController("select-tab");
export const ListTabs = operationController("list-tabs");
export const GetContent = operationController("get-content");
export const TakeSnapshot = operationController("take-snapshot");
export const FindElements = operationController("find-elements");
export const TakeScreenshot = operationController("take-screenshot");
export const ListConsoleMessages = operationController("list-console-messages");
export const ListNetworkRequests = operationController("list-network-requests");
export const GetNetworkRequest = operationController("get-network-request");
