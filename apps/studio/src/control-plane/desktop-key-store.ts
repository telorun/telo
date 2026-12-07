import { dpopKeyOf, generateDpopKeyPair, type DpopKey, type DpopKeyPair } from "../run/dpop-proof";

/**
 * The desktop webview's DPoP keys, one per control plane sign-in, in the
 * webview's IndexedDB (database `telo-studio-desktop-control-planes`): the
 * `CryptoKey` itself, non-extractable, which no script can read. A sign-in
 * makes a candidate key (store `pending`) that becomes the control plane's
 * key (store `keys`) only once the shell has redeemed the sign-in with it, so
 * a sign-in that fails leaves the one before working; signing in again —
 * as anyone — makes a new key, so no two sign-ins share one. The refresh
 * token is the shell's; nothing here works without it.
 */

export const DESKTOP_KEY_DATABASE = "telo-studio-desktop-control-planes";
const KEYS = "keys";
const PENDING = "pending";
const DATABASE_VERSION = 1;

interface KeyRecord extends DpopKeyPair {
  address: string;
}

/** No key is held for the control plane: it is signed in to again. */
export class NoSignInKeyError extends Error {
  constructor(address: string) {
    super(`Studio holds no sign-in key for ${address}. Sign in to it again.`);
    this.name = "NoSignInKeyError";
  }
}

export interface DesktopKeyStore {
  /** The key the control plane's sign-in is bound to. */
  key(address: string): Promise<DpopKey>;
  /** A new key for a sign-in under way, replacing any earlier candidate. */
  candidate(address: string): Promise<DpopKey>;
  /** The candidate becomes the control plane's key. */
  commit(address: string): Promise<void>;
  forget(address: string): Promise<void>;
}

export function indexedDbDesktopKeyStore(factory: () => IDBFactory = () => globalThis.indexedDB): DesktopKeyStore {
  let database: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    database ??= openDatabase(factory).then(
      (db) => {
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        return db;
      },
      (err: unknown) => {
        database = null;
        throw err;
      },
    );
    return database;
  };

  const transact = async <T>(
    stores: string[],
    mode: IDBTransactionMode,
    body: (transaction: IDBTransaction) => IDBRequest | null,
  ): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      const request = body(transaction);
      transaction.oncomplete = () => resolve((request?.result ?? undefined) as T);
      transaction.onerror = () => reject(storeError(transaction.error));
      transaction.onabort = () => reject(storeError(transaction.error));
    });
  };

  return {
    async key(address) {
      const record = await transact<KeyRecord | undefined>([KEYS], "readonly", (t) => t.objectStore(KEYS).get(address));
      if (!record) throw new NoSignInKeyError(address);
      return dpopKeyOf(checked(record));
    },
    async candidate(address) {
      const made = await generateDpopKeyPair();
      await transact([PENDING], "readwrite", (t) => t.objectStore(PENDING).put({ address, ...made }));
      return dpopKeyOf(made);
    },
    async commit(address) {
      let missing = false;
      await transact([KEYS, PENDING], "readwrite", (t) => {
        const pending = t.objectStore(PENDING);
        const reading = pending.get(address);
        reading.onsuccess = () => {
          const record = reading.result as KeyRecord | undefined;
          if (!record) {
            missing = true;
            return;
          }
          t.objectStore(KEYS).put(record);
          pending.delete(address);
        };
        return null;
      });
      if (missing) throw new Error(`Studio holds no sign-in key under way for ${address} to keep.`);
    },
    async forget(address) {
      await transact([KEYS, PENDING], "readwrite", (t) => {
        t.objectStore(KEYS).delete(address);
        t.objectStore(PENDING).delete(address);
        return null;
      });
    },
  };
}

function openDatabase(factory: () => IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let opening: IDBOpenDBRequest;
    try {
      const idb = factory();
      if (!idb) throw new Error("this webview offers no IndexedDB");
      opening = idb.open(DESKTOP_KEY_DATABASE, DATABASE_VERSION);
    } catch (err) {
      reject(storeError(err));
      return;
    }
    opening.onupgradeneeded = () => {
      for (const name of [KEYS, PENDING]) {
        if (!opening.result.objectStoreNames.contains(name)) opening.result.createObjectStore(name, { keyPath: "address" });
      }
    };
    opening.onblocked = () => reject(storeError(new Error("another Studio window holds an older store open")));
    opening.onerror = () => reject(storeError(opening.error));
    opening.onsuccess = () => resolve(opening.result);
  });
}

function checked(record: KeyRecord): DpopKeyPair {
  const { privateKey, publicJwk } = record;
  if (!(privateKey instanceof CryptoKey) || privateKey.type !== "private" || privateKey.extractable) {
    throw new Error(`The sign-in key kept for ${record.address} is not one Studio made; sign in to it again.`);
  }
  return { privateKey, publicJwk };
}

function storeError(cause: unknown): Error {
  const reason = cause instanceof Error || cause instanceof DOMException ? cause.message : String(cause ?? "aborted");
  return new Error(`Studio could not use its sign-in keys in the webview's storage (IndexedDB): ${reason}`, { cause });
}
