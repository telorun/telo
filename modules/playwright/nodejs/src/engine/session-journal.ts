import { ERR_JOURNAL_WRITER_LOST, type Journal, type JournalSnapshot } from "@telorun/record-stream";
import {
  ERR_PLAYWRIGHT_SESSION_DIVERGED,
  ERR_PLAYWRIGHT_SESSION_RELEASED,
  journalUnavailable,
  sessionDiverged,
  sessionLost,
} from "../playwright-error.js";
import { sessionDigest } from "../session-id.js";
import { type SessionHistory, readHistory } from "./session-history.js";
import { type DivergenceRecord, type OpenRecord, type RecordCipher, type SessionRecord } from "./session-record.js";

const PAGE_SIZE = 200;

/** Failures of a key whose browser is gone and whose steps may be replayed. */
const REPLAYABLE = new Set<string | undefined>([ERR_JOURNAL_WRITER_LOST, ERR_PLAYWRIGHT_SESSION_RELEASED]);

/** What a session's journal key says about it, for a process holding no browser for it. */
export type KeyJudgement =
  | { state: "unknown" }
  /** Ended: closed, expired, or removed. */
  | { state: "removed" }
  /** Its writer was heard from within its timeout. Not `readable`: the holder has
   *  another encryption key. */
  | { state: "held"; readable: boolean; history?: SessionHistory }
  /** No browser of it can be alive. `history` is absent when nothing was opened. */
  | { state: "abandoned"; version: string; silentMs: number; lastId: number; history?: SessionHistory }
  /** Answered as it ended, never replayed. */
  | { state: "ended"; history?: SessionHistory; error: Error };

/** The sessions of one host over a `RecordStream.Journal`. */
export class SessionJournal {
  constructor(
    readonly journal: Journal,
    readonly cipher: RecordCipher,
  ) {}

  get writerTimeoutMs(): number {
    return this.journal.settings.writerTimeoutMs;
  }

  /** Throws `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE` when the store does, and
   *  `ERR_PLAYWRIGHT_SESSION_LOST` for an abandoned key it cannot read. */
  async judge(session: string): Promise<KeyJudgement> {
    const digest = sessionDigest(session);
    const { key, entries } = await this.read(session, digest);
    if (key.state === "unknown") return { state: "unknown" };
    if (key.state === "removed" || key.state === "finished") return { state: "removed" };
    let records: Array<{ id: number; record: SessionRecord }>;
    try {
      records = this.unseal(digest, entries);
    } catch (err) {
      if (key.state === "open") return { state: "held", readable: false };
      throw sessionLost(session, "its journal records cannot be decrypted with this host's encryption key", err);
    }
    const history = readHistory(records);
    if (key.state === "open") return { state: "held", readable: true, history };
    const code = key.error?.code;
    if (REPLAYABLE.has(code)) {
      return { state: "abandoned", version: key.version!, silentMs: key.silentMs, lastId: key.lastId, history };
    }
    const divergence = records.map(({ record }) => record).find((record) => record.type === "divergence");
    const error =
      code === ERR_PLAYWRIGHT_SESSION_DIVERGED && divergence
        ? sessionDiverged(session, divergence as DivergenceRecord)
        : sessionLost(session, `its journal key was failed (${code ?? "no code"})`);
    return { state: "ended", history, error };
  }

  /** The history of a key this process writes; undefined when the key moved. */
  async readOwn(session: string): Promise<SessionHistory | undefined> {
    const digest = sessionDigest(session);
    const { key, entries } = await this.read(session, digest);
    return key.state === "open" ? readHistory(this.unseal(digest, entries)) : undefined;
  }

  async remove(session: string): Promise<void> {
    try {
      await this.journal.remove(sessionDigest(session));
    } catch (err) {
      throw journalUnavailable(session, err);
    }
  }

  /** End a session no browser of this process serves, whoever holds it. False when it
   *  is unknown, already ended or another host's; one that cannot be decrypted ends. */
  async close(session: string, host: string, engine: string): Promise<boolean> {
    const digest = sessionDigest(session);
    let key: JournalSnapshot;
    try {
      key = await this.journal.read(digest, 0, 1);
    } catch (err) {
      throw journalUnavailable(session, err);
    }
    if (key.state === "unknown" || key.state === "removed") return false;
    const open = this.readableOpen(digest, key.entries);
    if (open && (open.host !== host || open.engine !== engine)) return false;
    await this.remove(session);
    return true;
  }

  private readableOpen(digest: string, entries: JournalSnapshot["entries"]): OpenRecord | undefined {
    try {
      return readHistory(this.unseal(digest, entries))?.open;
    } catch {
      // Another encryption key sealed it: whoever holds the id may still end it.
      return undefined;
    }
  }

  private unseal(digest: string, entries: JournalSnapshot["entries"]): Array<{ id: number; record: SessionRecord }> {
    return entries.map(({ id, data }) => ({ id, record: this.cipher.unseal(digest, data) }));
  }

  /** One consistent snapshot: every page at the version of the first. */
  private async read(session: string, digest: string): Promise<{ key: JournalSnapshot; entries: JournalSnapshot["entries"] }> {
    try {
      for (;;) {
        const key = await this.journal.read(digest, 0, PAGE_SIZE);
        const entries = [...key.entries];
        let page = key;
        while (page.entries.length === PAGE_SIZE && page.version === key.version) {
          page = await this.journal.read(digest, entries[entries.length - 1]!.id, PAGE_SIZE);
          entries.push(...page.entries);
        }
        if (page.version === key.version) return { key, entries };
      }
    } catch (err) {
      throw journalUnavailable(session, err);
    }
  }
}
