import { readFile } from "node:fs/promises";
import { Agent } from "node:https";
import {
  ERR_INVOKE_CANCELLED,
  InvokeError,
  toPlainJson,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { discoverKind, type KindLookup, type ServedKind } from "./api-discovery.js";
import { exchange, noAnswerReason, type ApiAnswer, type ApiCall } from "./api-transport.js";
import { answerFailure, unavailable } from "./kubernetes-failures.js";

/** The slot holding the namespace-access fulfilment. */
const ACCESS = "/access";

/** How long one request may take, connecting and reading the answer included. */
const CALL_TIMEOUT_MS = 30_000;

interface OpenedAccess {
  server: URL;
  namespace: string;
  tokenFile: string;
  agent: Agent;
}

interface ConnectionResource {
  metadata: { name: string };
}

/**
 * Kubernetes.Connection — one namespace of one API server. The agent trusts the
 * need's CA alone; the token is read from its file on every call, so a rotated
 * one is used from the next request. A kind found by discovery is remembered, a
 * kind not found never is, so an operator installed later is found.
 */
export class ClusterConnection implements ResourceInstance {
  #opened: OpenedAccess | undefined;
  readonly #kinds = new Map<string, ServedKind>();

  constructor(
    private readonly resource: ConnectionResource,
    private readonly ctx: ResourceContext,
  ) {}

  get namespace(): string {
    return this.#open().namespace;
  }

  init(ctx: ResourceContext) {
    const need = ctx.resolveNeed(ACCESS);
    const server = new URL(String(toPlainJson(need.fields.server)));
    const agent = new Agent({ ca: String(need.fields.caCertificate), keepAlive: true });
    this.#opened = {
      server,
      namespace: String(need.fields.namespace),
      tokenFile: String(toPlainJson(need.fields.tokenFile)),
      agent,
    };
    return ctx.effect("API server trust", async () => ({ result: undefined, inverse: () => agent.destroy() }));
  }

  #open(): OpenedAccess {
    if (!this.#opened) {
      throw new Error(`Kubernetes.Connection "${this.resource.metadata.name}": the access is read by init(), which has not run`);
    }
    return this.#opened;
  }

  async #token(): Promise<string> {
    const { tokenFile } = this.#open();
    let text: string;
    try {
      text = await readFile(tokenFile, "utf8");
    } catch (err) {
      throw unavailable(`The token file ${tokenFile} cannot be read: ${noAnswerReason(err)}`);
    }
    const token = text.trim();
    if (token === "") throw unavailable(`The token file ${tokenFile} is empty`);
    return token;
  }

  /** One request, bounded and cancellable. Every way it can fail without an answer is `ERR_KUBERNETES_UNAVAILABLE`. */
  async call(call: ApiCall, invokeCtx?: InvokeContext): Promise<ApiAnswer> {
    const { server, agent } = this.#open();
    const token = await this.#token();
    const source = this.ctx.createCancellationSource();
    const unsubscribe = invokeCtx?.cancellation.onCancelled((reason) => source.cancel(reason));
    source.cancelAfter(CALL_TIMEOUT_MS);
    try {
      return await exchange(server, agent, token, call, source.token.signal);
    } catch (err) {
      if (invokeCtx?.cancellation.isCancelled) {
        const reason = invokeCtx.cancellation.reason;
        throw new InvokeError(ERR_INVOKE_CANCELLED, `Kubernetes request cancelled${reason ? ` (${reason})` : ""}`);
      }
      if (source.token.isCancelled) {
        throw unavailable(`The API server ${server.origin} did not answer within ${CALL_TIMEOUT_MS / 1000} s`);
      }
      throw unavailable(`The API server ${server.origin} did not answer: ${noAnswerReason(err)}`);
    } finally {
      unsubscribe?.();
      source.dispose();
    }
  }

  /** Where `kind` of `apiVersion` is served. A miss is looked up again at the next call. */
  async lookup(apiVersion: string, kind: string, invokeCtx?: InvokeContext): Promise<KindLookup> {
    const key = `${apiVersion}\n${kind}`;
    const known = this.#kinds.get(key);
    if (known) return { outcome: "served", kind: known };
    const lookup = await discoverKind(
      async (path) => {
        const answer = await this.call({ method: "GET", path }, invokeCtx);
        return answer.status === 404 ? undefined : answer;
      },
      apiVersion,
      kind,
      answerFailure,
    );
    if (lookup.outcome === "served") this.#kinds.set(key, lookup.kind);
    return lookup;
  }

  /** Drops what was learned about `kind`, after the server answered 404 for a place it was found at. */
  forget(apiVersion: string, kind: string): void {
    this.#kinds.delete(`${apiVersion}\n${kind}`);
  }

  /** The URL path of one object of a served kind in this connection's namespace. */
  objectPath(served: ServedKind, name: string): string {
    return `${served.base}/namespaces/${encodeURIComponent(this.namespace)}/${served.plural}/${encodeURIComponent(name)}`;
  }
}

export function isClusterConnection(candidate: unknown): candidate is ClusterConnection {
  const connection = candidate as Partial<Record<keyof ClusterConnection, unknown>> | null;
  return (
    typeof connection === "object" &&
    connection !== null &&
    typeof connection.call === "function" &&
    typeof connection.lookup === "function" &&
    typeof connection.objectPath === "function"
  );
}

export async function create(resource: ConnectionResource, ctx: ResourceContext): Promise<ClusterConnection> {
  return new ClusterConnection(resource, ctx);
}
