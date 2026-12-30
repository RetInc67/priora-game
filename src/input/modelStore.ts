export interface ModelChoice {
  file: File;
  reverse: boolean;
}

// IndexedDB keeps a file on this device only. A blocked store is non-fatal:
// an imported car can still run until the page closes.
export function modelStore(change?: ModelChoice | null): Promise<ModelChoice | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('priora.local', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('car');
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Хранилище занято'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('car', change === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('car');
      const read = change === undefined ? store.get('active') : null;
      if (change === null) store.delete('active');
      if (change) store.put(change, 'active');
      tx.oncomplete = () => {
        db.close();
        resolve(read?.result ?? null);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}
