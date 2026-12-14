/** Minimal promise wrapper around IndexedDB. Everything stays in the user's browser. */
const NAME = 'afterbeat';
const VERSION = 1;
export type Store = 'tracks' | 'files' | 'kv';

let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
      }),
  );
}

export const idb = {
  get: <T>(s: Store, key: string) => run<T | undefined>(s, 'readonly', (st) => st.get(key)),
  getAll: <T>(s: Store) => run<T[]>(s, 'readonly', (st) => st.getAll()),
  put: (s: Store, value: unknown, key?: string) => run(s, 'readwrite', (st) => (key === undefined ? st.put(value) : st.put(value, key))),
  delete: (s: Store, key: string) => run(s, 'readwrite', (st) => st.delete(key)),
  clear: (s: Store) => run(s, 'readwrite', (st) => st.clear()),
  /** Many writes in one transaction (a 3000-track folder import must not open 3000 transactions). */
  putMany: (s: Store, values: unknown[]) => open().then((db) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction(s, 'readwrite');
    const st = tx.objectStore(s);
    for (const v of values) st.put(v);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  })),
  deleteMany: (s: Store, keys: string[]) => open().then((db) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction(s, 'readwrite');
    const st = tx.objectStore(s);
    for (const k of keys) st.delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  })),
};

export async function safe<T>(p: Promise<T>): Promise<T | undefined> {
  try { return await p; } catch (e) { console.warn('[afterbeat] storage:', e); return undefined; }
}
