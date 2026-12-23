import { isVersionedJournal, type Journal, type JournalWriter } from "@telorun/record-stream";
import { isInvokeError, type ResourceContext, type ResourceInstance } from "@telorun/sdk";

interface Inputs {
  member: "claim" | "append" | "touch" | "fail" | "finish" | "read" | "claimAt" | "contest" | "removeAt" | "resync";
  key: string;
  as?: string;
  version?: string;
}

const refusalCode = (err: unknown): string => {
  if (isInvokeError(err) && err.code.startsWith("ERR_JOURNAL_")) return err.code;
  throw err;
};

class Writers implements ResourceInstance {
  private readonly held = new Map<string, JournalWriter>();

  constructor(
    private readonly journal: unknown,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke({ member, key, as = key, version }: Inputs): Promise<Record<string, unknown>> {
    const journal: Journal = this.ctx.resolveRef(this.journal, isVersionedJournal, () => "'journal'", "RecordStream.Journal");
    const hold = (writer: JournalWriter) => {
      this.held.set(as, writer);
      return { lastId: writer.lastId };
    };
    const writer = (): JournalWriter => {
      const held = this.held.get(as);
      if (!held) throw new Error(`No writer is held as '${as}'.`);
      return held;
    };
    try {
      switch (member) {
        case "claim":
          return hold(await journal.claim(key));
        case "append":
          return { id: await writer().append(as) };
        case "touch":
          await writer().touch();
          return {};
        case "fail":
          await writer().fail(new Error("stopped"));
          return {};
        case "finish":
          await writer().finish();
          return {};
        case "read": {
          const { state, version: at, silentMs, lastId } = await journal.read(key, 0, 0);
          return { state, version: at, silentMs, lastId };
        }
        case "claimAt":
          return hold(await journal.claimAt(key, version!));
        case "contest": {
          const taken = await Promise.allSettled([journal.claimAt(key, version!), journal.claimAt(key, version!)]);
          return {
            won: taken.filter((outcome) => outcome.status === "fulfilled").length,
            refused: taken.flatMap((outcome) => (outcome.status === "rejected" ? [refusalCode(outcome.reason)] : [])),
          };
        }
        case "removeAt":
          return { outcome: await journal.removeAt(key, version!) };
        case "resync":
          return { lastId: await writer().resync() };
      }
    } catch (err) {
      return { refused: refusalCode(err) };
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: { journal: unknown }, ctx: ResourceContext): Promise<Writers> {
  return new Writers(resource.journal, ctx);
}
