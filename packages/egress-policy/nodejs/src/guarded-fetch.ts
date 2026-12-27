import type { DestinationList } from "./destination-list.js";
import type { GuardedConnectorOptions } from "./guarded-connector.js";

/**
 * A `fetch` whose every connection — a redirect's included — is judged by `list` as it opens. A
 * refusal is the `EgressDeniedError` in the cause chain of the `TypeError` it rejects with. It keeps
 * connections of its own and installs nothing process-wide: make one per list and keep it.
 */
export function guardedFetch(list: DestinationList, options: GuardedConnectorOptions = {}): typeof fetch {
  let transport: Promise<typeof fetch> | undefined;
  return async (input, init) => (await (transport ??= openTransport(list, options)))(input, init);
}

/** Loaded at the first request, undici being slow to load and most processes never asking. */
async function openTransport(list: DestinationList, options: GuardedConnectorOptions): Promise<typeof fetch> {
  const [undici, { guardedConnector }] = await Promise.all([
    import("undici/index.js"),
    import("./guarded-connector.js"),
  ]);
  const dispatcher = new undici.Agent({ connect: guardedConnector(list, options) });

  const undiciForm = (form: FormData): InstanceType<typeof undici.FormData> => {
    const copy = new undici.FormData();
    form.forEach((value, name) => copy.append(name, value));
    return copy;
  };
  return (async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    // undici reads its own `Request` and `FormData` alone; the runtime's are handed over in parts.
    const parts = input instanceof Request ? partsOf(new Request(input, init)) : init;
    const body = parts.body instanceof FormData ? undiciForm(parts.body) : parts.body;
    const url = input instanceof Request ? input.url : input;
    return undici.fetch(url, { ...parts, body, dispatcher } as Parameters<typeof undici.fetch>[1]);
  }) as unknown as typeof fetch;
}

function partsOf(request: Request): RequestInit & { duplex?: "half" } {
  const { method, headers, redirect, signal, body } = request;
  return { method, headers, redirect, signal, ...(body ? { body, duplex: "half" } : {}) };
}
