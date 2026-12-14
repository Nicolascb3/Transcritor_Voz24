/**
 * Lightweight IndexedDB storage for persisting generated audio takes locally
 * so reloads do not consume extra TTS API quota.
 */

const DB_NAME = "voz24_takes_db";
const STORE_NAME = "takes";
const DB_VERSION = 1;

export interface StoredTakeRecord {
  id: string;
  createdAt: string;
  voiceName: string;
  language?: string;
  style: string;
  pace: string;
  model: string;
  targetSeconds: number;
  originalDuration: number;
  sampleRate: number;
  rawWavBytes: Uint8Array;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveTakeRecord(record: StoredTakeRecord): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function loadTakeRecords(): Promise<StoredTakeRecord[]> {
  try {
    const db = await openDatabase();
    const records = await new Promise<StoredTakeRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredTakeRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return records.sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 12);
  } catch {
    return [];
  }
}
