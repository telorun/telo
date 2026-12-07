import { dpopKeyOf, generateDpopKeyPair, type DpopKey, type DpopKeyPair } from "../run/dpop-proof";

/**
 * What the browser build keeps of its sign-in to a control plane, in the page
 * origin's IndexedDB (database `telo-studio-control-planes`, store `sign-in`,
 * one record per control plane address): the non-extractable DPoP key its
 * tokens are bound to, and the refresh token. The key is the `CryptoKey`
 * itself, which no script can read; the refresh token works only with it.
 * Access tokens are never kept. Clearing the site's data removes both.
 */

export const SIGN_IN_DATABASE = "telo-studio-control-planes";
export const SIGN_IN_STORE = "sign-in";
const DATABASE_VERSION = 1;

interface SignInRecord extends DpopKeyPair {
  address: string;
  refreshToken: string | null;
}

export interface SignInStore {
  /** The address's key, made and kept on first use. */
  key(address: string): Promise<DpopKey>;
  refreshToken(address: string): Promise<string | null>;
  /** Keeps the refresh token beside the key it is bound to. */
  setRefreshToken(address: string, token: string | null): Promise<void>;
  /** Deletes the key and the refresh token. */
  forget(address: string): Promise<void>;
}

export function indexedDbSignInStore(factory: () => IDBFactory = () => globalThis.indexedDB): SignInStore {
  let database: Promise<IDBDatabase> | null = null;
  const keys = new Map<string, Promise<DpopKey>>();

  const open = (): Promise<IDBDatabase> => {
    database ??= openDatabase(factory).then(
      (db) => {
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        db.onclose = () => {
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

  const read = async (address: string): Promise<SignInRecord | undefined> => {
    const db = await open();
    return request<SignInRecord | undefined>(
      db.transaction(SIGN_IN_STORE, "readonly").objectStore(SIGN_IN_STORE).get(address),
    );
  };

  /** One read-modify-write of the address's record, in one transaction. */
  const update = async (
    address: string,
    change: (existing: SignInRecord | undefined) => SignInRecord | null,
  ): Promise<SignInRecord | null> => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(SIGN_IN_STORE, "readwrite");
      const store = transaction.objectStore(SIGN_IN_STORE);
      let result: SignInRecord | null = null;
      const reading = store.get(address);
      reading.onsuccess = () => {
        result = change(reading.result as SignInRecord | undefined);
        if (result) store.put(result);
        else store.delete(address);
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(storeError("keep", transaction.error));
      transaction.onabort = () => reject(storeError("keep", transaction.error));
    });
  };

  const loadKey = async (address: string): Promise<DpopKey> => {
    const stored = await read(address);
    if (stored) return dpopKeyOf(checkedRecord(stored));
    const made = await generateDpopKeyPair();
    // Another tab may have made one meanwhile: the first kept wins.
    const kept = await update(address, (existing) => existing ?? { address, ...made, refreshToken: null });
    return dpopKeyOf(checkedRecord(kept!));
  };

  return {
    key(address) {
      let key = keys.get(address);
      if (!key) {
        key = loadKey(address);
        keys.set(address, key);
        key.catch(() => {
          if (keys.get(address) === key) keys.delete(address);
        });
      }
      return key;
    },
    async refreshToken(address) {
      return (await read(address))?.refreshToken ?? null;
    },
    async setRefreshToken(address, token) {
      const kept = await update(address, (existing) => (existing ? { ...existing, refreshToken: token } : null));
      if (!kept && token !== null) throw new Error("Studio has no sign-in key for this server to keep the sign-in with.");
    },
    async forget(address) {
      keys.delete(address);
      await update(address, () => null);
    },
  };
}

function openDatabase(factory: () => IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let opening: IDBOpenDBRequest;
    try {
      const idb = factory();
      if (!idb) throw new Error("this browser offers no IndexedDB");
      opening = idb.open(SIGN_IN_DATABASE, DATABASE_VERSION);
    } catch (err) {
      reject(storeError("open", err));
      return;
    }
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains(SIGN_IN_STORE)) {
        opening.result.createObjectStore(SIGN_IN_STORE, { keyPath: "address" });
      }
    };
    opening.onblocked = () => reject(storeError("open", new Error("another Studio tab holds an older store open")));
    opening.onerror = () => reject(storeError("open", opening.error));
    opening.onsuccess = () => resolve(opening.result);
  });
}

function request<T>(req: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onerror = () => reject(storeError("read", req.error));
    req.onsuccess = () => resolve(req.result as T);
  });
}

function checkedRecord(record: SignInRecord): DpopKeyPair {
  const { privateKey, publicJwk } = record;
  if (
    !(privateKey instanceof CryptoKey) ||
    privateKey.type !== "private" ||
    privateKey.extractable ||
    typeof publicJwk?.x !== "string" ||
    typeof publicJwk?.y !== "string"
  ) {
    throw new Error("The sign-in key kept in this browser is not one Studio made; clear the site's data and sign in again.");
  }
  return { privateKey, publicJwk };
}

function storeError(action: "open" | "read" | "keep", cause: unknown): Error {
  const reason = cause instanceof Error || cause instanceof DOMException ? cause.message : String(cause);
  return new Error(`Studio could not ${action} its sign-in in this browser's storage (IndexedDB): ${reason}`, {
    cause,
  });
}
