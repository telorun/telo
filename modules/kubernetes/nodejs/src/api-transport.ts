import { request, type Agent } from "node:https";

/** The largest answer read; discovery lists and single objects are far smaller. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

export interface ApiCall {
  method: "GET" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string>;
  /** Sent as the body's content type, with `body`. */
  contentType?: string;
  body?: string;
}

export interface ApiAnswer {
  status: number;
  text: string;
}

/** No answer arrived: the reason is what the peer or the platform reported. */
export class NoAnswer extends Error {}

const REASONS: Readonly<Record<string, string>> = {
  ECONNREFUSED: "connection refused",
  ECONNRESET: "connection reset",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "host not found",
  ETIMEDOUT: "connection timed out",
  EHOSTUNREACH: "host unreachable",
  ENETUNREACH: "network unreachable",
};

/** One exchange with the API server over `agent`, which trusts only the connection's CA. */
export function exchange(
  server: URL,
  agent: Agent,
  token: string,
  call: ApiCall,
  signal: AbortSignal,
): Promise<ApiAnswer> {
  const query = call.query ? `?${new URLSearchParams(call.query).toString()}` : "";
  const body = call.body === undefined ? undefined : Buffer.from(call.body);
  const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${token}` };
  if (body) {
    headers["content-type"] = call.contentType ?? "application/json";
    headers["content-length"] = String(body.length);
  }
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        agent,
        method: call.method,
        hostname: server.hostname.replace(/^\[(.*)\]$/, "$1"),
        port: server.port || 443,
        path: `${server.pathname.replace(/\/+$/, "")}${call.path}${query}`,
        headers,
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_ANSWER_BYTES) {
            res.destroy(new NoAnswer(`the answer is larger than ${MAX_ANSWER_BYTES} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

/** What a transport failure says, in words that never carry a header. */
export function noAnswerReason(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && REASONS[code]) return REASONS[code];
  return err instanceof Error && err.message ? err.message : "no reason given";
}
