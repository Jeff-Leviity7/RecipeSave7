// Keeps the Library's index and each recipe's data file on this device (IndexedDB), so the
// page opens at once and a refresh downloads only data files that changed in Drive.

const DB_NAME = 'recipesave7-library';
const STORE = 'cache';

let opening: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    opening = undefined;
    throw err;
  });
  return opening;
}

function run<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(d.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

/** Cache problems (private mode, full disk) never stop the Library; they only make it slower. */
export const libraryCache = {
  get: <T>(key: string): Promise<T | undefined> =>
    run<T | undefined>(
      'readonly',
      (s) => s.get(key) as IDBRequest<T | undefined>,
    ).catch(() => undefined),
  put: (key: string, value: unknown): Promise<void> =>
    run('readwrite', (s) => s.put(value, key)).then(
      () => undefined,
      () => undefined,
    ),
};
