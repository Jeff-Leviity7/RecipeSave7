// Keeps scanned cards on this device (IndexedDB) until they are saved to Drive, so a closed tab
// or a phone that drops the app in the background does not lose a stack of photos.

const DB_NAME = 'recipesave7';
const STORE = 'scans';

let opening: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    opening = undefined;
    throw err;
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(d.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const scanStore = {
  all: <T>() => run<T[]>('readonly', (s) => s.getAll() as IDBRequest<T[]>),
  put: (item: { id: string }) => run('readwrite', (s) => s.put(item)).then(() => undefined),
  delete: (id: string) => run('readwrite', (s) => s.delete(id)).then(() => undefined),
};
