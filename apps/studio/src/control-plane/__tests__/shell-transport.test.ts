import { afterEach, describe, expect, it, vi } from "vitest";

import { TransportError } from "../control-plane-transport";
import { SEND_CHUNK, shellTransport, utf8Length } from "../shell-transport";
import { installFakeShell, type FakeShell } from "./fake-shell";

const WINDOW = 1024 * 1024;
const ADDRESS = "https://cp.test";

let shell: FakeShell;

afterEach(() => {
  shell?.uninstall();
  vi.unstubAllGlobals();
});

/** An answer of `chunks` × `size` bytes, counting what the shell pulled of it. */
function streamed(chunks: number, size: number): { response: Response; pulled: () => number } {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled === chunks) return controller.close();
        pulled += 1;
        controller.enqueue(new Uint8Array(size).fill(pulled % 251));
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { status: 200 }), pulled: () => pulled };
}

describe("the shell's byte transport, from the page", () => {
  it("streams a 64 MiB change set in chunks the shell holds under its budget", async () => {
    shell = installFakeShell();
    let received = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_url, init) => {
        received = (init?.body as Uint8Array).byteLength;
        return new Response(null, { status: 204 });
      }),
    );
    const body = new Uint8Array(64 * 1024 * 1024);
    const response = await shellTransport(ADDRESS).fetch(`${ADDRESS}/v1/x`, { method: "POST", body });
    expect(response.status).toBe(204);
    expect(received).toBe(body.byteLength);
    expect(shell.largestSent).toBe(SEND_CHUNK);
    expect(shell.peakHeld).toBeLessThanOrEqual(WINDOW);
  });

  it("acknowledges an answer only as it is read, so an unread one stops at the window", async () => {
    shell = installFakeShell();
    const size = 64 * 1024;
    const long = streamed(256, size);
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(long.response));
    const read = await shellTransport(ADDRESS).fetch(`${ADDRESS}/v1/logs`);
    expect((await read.arrayBuffer()).byteLength).toBe(256 * size);
    expect(shell.peaks[0]).toBeLessThan(WINDOW + size);

    const unread = streamed(256, size);
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(unread.response));
    await shellTransport(ADDRESS).fetch(`${ADDRESS}/v1/logs`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unread.pulled()).toBe(WINDOW / size);
  });

  it("rejects as fetch does: an abort as an AbortError, a refusal as a TypeError with the shell's reason", async () => {
    shell = installFakeShell();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)));
    const controller = new AbortController();
    const pending = shellTransport(ADDRESS).fetch(`${ADDRESS}/v1/x`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("s1.cp.test presented a certificate the CA pinned for Lab does not vouch for")));
    const refused = await shellTransport(ADDRESS).fetch(`${ADDRESS}/v1/x`).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(TypeError);
    expect(refused).toBeInstanceOf(TransportError);
    expect(refused).toMatchObject({ code: "control_plane_unreachable", message: expect.stringContaining("the CA pinned for Lab") });
  });

  it("opens a WebSocket whose frames arrive as a WebSocket's do and whose sends keep their order", async () => {
    shell = installFakeShell();
    const sent: unknown[] = [];
    let server!: EventTarget & { readyState: number };
    class NetworkSocket extends EventTarget {
      readyState = 0;
      binaryType = "blob";
      constructor(readonly url: string) {
        super();
        server = this;
      }
      send(data: unknown) {
        sent.push(typeof data === "string" ? data : [...(data as Uint8Array)]);
      }
      close(code: number, reason: string) {
        this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: true }));
      }
    }
    vi.stubGlobal("WebSocket", NetworkSocket);
    const socket = shellTransport(ADDRESS).socket("wss://s1.cp.test/v1/sessions/s1/io?ticket=t");
    socket.binaryType = "arraybuffer";
    const events: unknown[] = [];
    socket.addEventListener("open", () => events.push("open"));
    socket.addEventListener("message", (event) => events.push(event.data instanceof ArrayBuffer ? [...new Uint8Array(event.data)] : event.data));
    const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve));

    await vi.waitFor(() => expect(server).toBeDefined());
    server.dispatchEvent(new Event("open"));
    await vi.waitFor(() => expect(socket.readyState).toBe(1));
    server.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([0, 0, 0, 1, 0, 104]).buffer }));
    server.dispatchEvent(new MessageEvent("message", { data: '{"type":"gap"}' }));
    socket.send(new Uint8Array([1, 2]));
    socket.send('{"type":"resize","cols":80,"rows":24}');
    socket.close(1000, "client closed");

    expect(await closed).toMatchObject({ code: 1000, reason: "client closed", wasClean: true });
    expect(events).toEqual(["open", [0, 0, 0, 1, 0, 104], '{"type":"gap"}']);
    expect(sent).toEqual([[1, 2], '{"type":"resize","cols":80,"rows":24}']);
    expect(utf8Length("é€😀")).toBe(new TextEncoder().encode("é€😀").byteLength);
  });
});
