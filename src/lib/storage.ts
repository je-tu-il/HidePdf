import { Rect } from './redactionEngine';

export interface SavedDoc {
  id: string;
  name: string;
  size: number;
  updatedAt: number;
  numPages: number;
  pdfBytes: ArrayBuffer;
  redactions: { pageIndex: number; rects: Rect[] }[];
}

export type SavedDocMeta = Omit<SavedDoc, 'pdfBytes'>;

const DB_NAME = 'SecurePdfStore';
const DB_VERSION = 1;
const STORE_NAME = 'documents';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') {
      return reject(new Error('IndexedDB not available in SSR'));
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveDocumentToDb(doc: SavedDoc): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(doc);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getDocumentListFromDb(): Promise<SavedDocMeta[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();

    req.onsuccess = () => {
      const all: SavedDoc[] = req.result || [];
      // Sort by updatedAt descending
      all.sort((a, b) => b.updatedAt - a.updatedAt);
      // Return metadata without heavy pdfBytes
      const meta = all.map(({ pdfBytes: _, ...rest }) => rest);
      resolve(meta);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getDocumentFromDb(id: string): Promise<SavedDoc | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteDocumentFromDb(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
