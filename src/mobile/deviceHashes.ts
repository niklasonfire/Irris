// Store only the hash and the MediaStore version (including original access).
// A cache failure must never prevent browsing or a fresh scan.
const store = 'hashes';
let database: Promise<IDBDatabase> | undefined;
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('irris-device', 2);
    request.onupgradeneeded = () => {
      // Discard fingerprints made before we revalidated the revision after every read.
      if (request.result.objectStoreNames.contains(store)) request.result.deleteObjectStore(store);
      request.result.createObjectStore(store);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

export async function savedHashes(): Promise<Map<string, string>> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(new Map(request.result));
    request.onerror = () => reject(request.error);
  });
}

export async function rememberHashes(entries: [string, string, string][]) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const hashes = tx.objectStore(store);
  for (const [id, path, hash] of entries) hashes.put([path, hash], id);
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
