import type { Rect } from './redactionEngine';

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

async function withDocumentStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = operation(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? request.error ?? new Error('Transaction IndexedDB annulée'));
    });
  } finally {
    db.close();
  }
}

export async function saveDocumentToDb(doc: SavedDoc): Promise<void> {
  await withDocumentStore('readwrite', store => store.put(doc));
}

export async function getDocumentListFromDb(): Promise<SavedDocMeta[]> {
  const documents: SavedDoc[] = await withDocumentStore('readonly', store => store.getAll());
  return documents.sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ pdfBytes: _pdfBytes, ...metadata }) => metadata);
}

export async function getDocumentFromDb(id: string): Promise<SavedDoc | null> {
  const document: SavedDoc | undefined = await withDocumentStore('readonly', store => store.get(id));
  return document ?? null;
}

export async function deleteDocumentFromDb(id: string): Promise<void> {
  await withDocumentStore('readwrite', store => store.delete(id));
}
