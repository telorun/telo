import { isDeepStrictEqual } from "node:util";
import {
  type OperationName,
  type OperationOutput,
  type PerformRequest,
  PLAYWRIGHT_HOST_ABI,
  type PlaywrightHost,
  type SessionOptions,
  type TabEntry,
} from "@telorun/playwright";
import { type InvokeContext, InvokeError, PLAIN_ENCODINGS, type ResourceInstance, writePlainJson } from "@telorun/sdk";
import wire from "../../../../../conformance/wire.json" with { type: "json" };

interface Row {
  session: string;
  call: object;
  /** Null for a response nobody receives. */
  response: object | null;
  outcome: { answer?: unknown; failure?: { code: string; message?: string; data?: unknown } };
}

/** A host that takes exactly the calls of the wire's rows and answers each as its row says. */
export class WireHost implements PlaywrightHost, ResourceInstance {
  private readonly calls = new Map<string, { made: number; cancelled: number }>();

  abi(): string {
    return PLAYWRIGHT_HOST_ABI;
  }

  open({ session, options }: { session: string; options: SessionOptions }, ctx: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    return this.answer(session, { open: options }, ctx) as Promise<{ tabs: TabEntry[] }>;
  }

  async close({ session }: { session: string }, ctx: InvokeContext): Promise<void> {
    await this.answer(session, { close: {} }, ctx);
  }

  async perform<O extends OperationName>({ session, operation, inputs, replay }: PerformRequest<O>, ctx: InvokeContext): Promise<OperationOutput<O>> {
    const answer = (await this.answer(session, { perform: operation, inputs, replay }, ctx)) as Record<string, unknown>;
    const typed = { ...answer };
    if (answer.duration) typed.duration = PLAIN_ENCODINGS["cel-duration"]!.decode(answer.duration as string);
    for (const member of ["content", "requestBody", "responseBody"]) {
      if (answer[member]) typed[member] = PLAIN_ENCODINGS.base64url!.decode(answer[member] as string);
    }
    return typed as OperationOutput<O>;
  }

  callsOf(session: string): { made: number; cancelled: number } {
    return this.calls.get(session) ?? { made: 0, cancelled: 0 };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private async answer(session: string, call: object, { cancellation }: InvokeContext): Promise<unknown> {
    const row = (wire.rows as Row[]).find((candidate) => candidate.session === session);
    const received: unknown = JSON.parse(writePlainJson(call));
    if (!row || !isDeepStrictEqual(received, row.call)) {
      throw new Error(`No row holds the call ${writePlainJson({ session, ...call })}; that session's is ${JSON.stringify(row?.call)}.`);
    }
    const calls = this.callsOf(session);
    this.calls.set(session, calls);
    calls.made++;
    if (!row.response) {
      await new Promise<void>((resolve) => cancellation.onCancelled(() => resolve()));
      calls.cancelled++;
      cancellation.throwIfCancelled();
    }
    const { answer, failure } = row.outcome;
    if (failure) throw new InvokeError(failure.code, failure.message ?? "", failure.data);
    return answer;
  }
}

export function register(): void {}

export async function create(): Promise<WireHost> {
  return new WireHost();
}
