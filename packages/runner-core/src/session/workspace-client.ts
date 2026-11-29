import { WorkloadUnreachable, type WorkspaceAccess } from "../backend.js";
import type { WorkspaceChangeSet, WorkspaceTree } from "../contract.js";

/**
 * HTTP client for the `workspace` container's surface, shared by both backends:
 * the container is the same image running the same manifest whether it is a
 * sibling container on a docker network or a container in a kubernetes pod, so
 * only the base URL differs.
 *
 * The runner reaches it over its own network (a pod IP, a container address) and
 * proxies it outward. It is never published.
 */
export class WorkspaceClient implements WorkspaceAccess {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 30_000,
  ) {}

  async tree(): Promise<WorkspaceTree> {
    return this.request<WorkspaceTree>("GET", "/workspace");
  }

  async readFile(path: string): Promise<{ content: string; size: number }> {
    return this.request<{ content: string; size: number }>(
      "GET",
      `/workspace/file?path=${encodeURIComponent(path)}`,
    );
  }

  async apply(changes: WorkspaceChangeSet): Promise<{ written: number; deleted: number }> {
    return this.request<{ written: number; deleted: number }>("POST", "/workspace", changes);
  }

  /** Re-run one app with no file change: rewrite its entry manifest with the
   *  bytes it already holds, through the same write path everything else takes.
   *  That is what makes `reload` need no signalling into the container, no
   *  shared PID namespace and no `exec` — RBAC is unchanged. */
  async touch(path: string): Promise<void> {
    const file = await this.request<{ content: string }>(
      "GET",
      `/workspace/file?path=${encodeURIComponent(path)}&encoding=base64`,
    );
    await this.apply({ write: [{ path, content: file.content, encoding: "base64" }] });
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const { response, text } = await this.exchange(method, path, body, controller.signal);
      if (!response.ok) {
        // Surfaced, never swallowed: a workspace that has stopped answering is
        // the one failure that makes every later edit silently do nothing.
        throw new Error(`workspace ${method} ${path} failed: ${response.status} ${text.slice(0, 500)}`);
      }
      return JSON.parse(text) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async exchange(
    method: string,
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<{ response: Response; text: string }> {
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        signal,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      return { response, text: await response.text() };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new WorkloadUnreachable(`workspace ${method} ${path} could not be reached: ${reason}`, { cause: err });
    }
  }
}
