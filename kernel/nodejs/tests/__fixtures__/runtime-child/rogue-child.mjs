// A child process that speaks the runtime link until it sends a frame its parent must
// refuse: it says hello, answers the run, then — after reporting `Runtime.Exited` when
// argv says `after-exited` — sends a frame naming another session, and waits to be killed.
// Under `never-exits` it reports, closes the link and stays, as a process stuck in its own exit does.
import "./typescript-hooks.mjs";
import { connect } from "node:net";

const { FrameReader, decodeTypedFrame } = await import("../../../../../sdk/nodejs/src/index.ts");
const { encodeLinkFrame, RUNTIME_LINK_GENERATION } = await import("../../../src/runtime-link.ts");
const { linkAddressPath, linkTokenBytes } = await import("../../../src/runtime-link-address.ts");

const neverExits = process.argv[2] === "never-exits";
const afterExited = neverExits || process.argv[2] === "after-exited";
const control = connect({ path: linkAddressPath(process.env.TELO_CHILD_LINK_ADDRESS) });
control.write(linkTokenBytes(process.env.TELO_CHILD_LINK_TOKEN));
const send = (id, session, type, payload) => control.write(encodeLinkFrame({ id, session, type, payload }));
const reader = new FrameReader();

control.on("data", (chunk) => {
  for (const frame of reader.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))) {
    const { id, session, type } = decodeTypedFrame(frame.meta);
    if (type !== "Runtime.Run") continue;
    send(id, session, "Runtime.Run", { ok: { run: "r1", session, stdin: "stdin", stdout: "stdout", stderr: "stderr" } });
    if (afterExited) send(2, session, "Runtime.Exited", { session, run: "r1", exitCode: 0 });
    if (neverExits) {
      control.end();
      continue;
    }
    send(4, "s9", "Runtime.Started", { session: "s9", run: "r1" });
  }
});
control.on("error", () => {});
send(0, null, "Session.Hello", {
  generation: RUNTIME_LINK_GENERATION,
  kernel: { telo: "0.0.0", runtime: { name: "node", version: process.versions.node } },
});
setInterval(() => {}, 1 << 30);
