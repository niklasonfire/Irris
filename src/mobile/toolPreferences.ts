const store = 'preferences';
const key = 'toolOrder';

function openPreferences() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('irris-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

interface StoredOrder {
  mode: string;
  custom: string[];
}

export async function savedOrder(): Promise<StoredOrder | undefined> {
  const db = await openPreferences();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(key);
    db.close();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Wait for the durable commit before returning to the grid, even if Android kills the app immediately.
export async function saveOrder(order: StoredOrder) {
  const db = await openPreferences();
  const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
  tx.objectStore(store).put(order, key);
  db.close();
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
