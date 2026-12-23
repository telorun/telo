import { errorValueOf, type InvokeError } from "@telorun/sdk";
import { expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { runningFixture } from "./reconciled-app.js";

/**
 * A reload answers as a fresh boot of the same files does. The application of
 * `__fixtures__/reconcile-answers` answers what a load settles — mappings along
 * `extends`, template bodies, embedded files, module paths, plain-encoded
 * literals, contracts, texts, functions, zones, needs, prepared documents — and
 * whatever a later load holds of it as written would show in an answer.
 */
const ENV = { TELO_NEED_TEMPO__PER_MINUTE: "120" };
const ASKED = [
  "Self.Louder.louder",
  "Self.Loudest.loudest",
  "Self.Quiet.quiet",
  "Self.AnswersToo.answers",
  "Voices.Say.says",
  "Voices.Say.asides",
  "Voices.Echo.echo",
  "Voices.Say.calls",
  "Voices.Say.prepares",
  "Voices.Hall.hall",
  "Telo.Sequence.duets",
  "First.Speaks.speaks",
  "Telo.Sequence.scene",
  "Telo.Sequence.fails",
];


async function answersOf(kernel: Kernel): Promise<Record<string, unknown>> {
  const answers: Record<string, unknown> = {};
  for (const name of ASKED) {
    answers[name] = await kernel.invoke(name, name === "Self.AnswersToo.answers" ? { who: "you" } : {}).catch((error: InvokeError) => ({
      code: error.code,
      message: error.message,
      data: error.data,
      displayMessage: error.displayMessage,
      reported: kernel.failureDiagnostics(error),
      frames: errorValueOf(error).frames,
    }));
  }
  return answers;
}

it("answers after any edit as a fresh boot of the edited files does", async () => {
  const app = await runningFixture("reconcile-answers", { env: ENV });
  const booted = async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: ENV });
    try {
      await kernel.load(app.file);
      await kernel.boot();
      return await answersOf(kernel);
    } finally {
      await kernel.teardown();
    }
  };
  const edited = async (replaced: string, file: string, ...edits: (readonly [from: string, to: string])[]) => {
    await app.editFile(file, ...edits);
    expect((await app.kernel.reconcile()).reinitialized).toContain(replaced);
    expect(await answersOf(app.kernel), edits.at(-1)![1]).toEqual(await booted());
  };
  const refused = async (code: string, from: string, to: string) => {
    const before = await answersOf(app.kernel);
    await app.editFile("telo.yaml", [from, to]);
    await expect(app.kernel.reconcile()).rejects.toMatchObject({ code });
    expect(await answersOf(app.kernel), to).toEqual(before);
    await app.editFile("telo.yaml", [to, from]);
  };

  // What nothing asked here holds is swapped, in the application and in a library, and what a duet holds restarted.
  await edited("Acme.Greeter/other", "telo.yaml", ["# An application", "#\n#\n# An application"], ["text: Other", "text: Another"]);
  await edited("Acme.Store/store", "telo.yaml", ["file: first", "file: second"]);
  await edited("Self.Say/Voices.aside", "voices/telo.yaml", ["# The library", "#\n#\n# The library"], ["note: aside", "note: apart"]);
  await refused("ERR_MANIFEST_VALIDATION_FAILED", "text: Another", "txet: Another");
  await refused("ERR_RESOURCE_INITIALIZATION_FAILED", "text: Another", "text: Another\nfails: true");

  // What is: rebuilt over what stands.
  await edited("Self.Louder/louder", "telo.yaml", ["words: [so, loud]", "words: [very, loud]"]);
  await edited("Voices.Say/says", "note.txt", ["A note.", "Another note."]);
  await edited("Self.Quiet/quiet", "voices/telo.yaml", ["word + '!'", "word + '.'"]);
  await edited("Voices.Say/says", "voices/telo.yaml", ["properties: { wait: { x-telo-type: Telo.Duration }, word", "properties: { wait: { type: string }, word"]);

  // In a library imported twice and in the one shared by all, over and over.
  await edited("Telo.Definition/First.Speaks", "duets/telo.yaml", ["+ variables.word", "+ ' ' + variables.word"]);
  await edited("Telo.Function/Second.tuned", "duets/telo.yaml", ["word + '~'", "word + '.'"], ["word: partner", "word: other"]);
  await edited("Acme.Greeter/Stage.echoes", "stage/telo.yaml", ["text: stage", "text: boards"]);
  await edited("Acme.Store/Stage.boards", "stage/telo.yaml", ["file: boards", "file: planks"]);
  await edited("Telo.Import/First", "telo.yaml", ["file: second", "file: third"]);
  await edited("Telo.Definition/First.Speaks", "duets/telo.yaml", ["+ ' ' + variables.word", "+ variables.word"]);
}, 300_000);
