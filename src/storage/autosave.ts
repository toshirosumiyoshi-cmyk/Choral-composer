/**
 * IndexedDB への自動保存と復旧用スナップショット。
 * iPad Safari ではホーム画面未追加のサイトのデータが消えることがあるため、JSON 書き出しも併用すること。
 */
import type { Project } from '../domain/types';
import { deserializeProject, serializeProject } from './json';

const DB_NAME = 'choral-composer';
const STORE = 'projects';
const CURRENT_KEY = 'current';
const SNAPSHOT_PREFIX = 'snapshot:';
const MAX_SNAPSHOTS = 10;

function openDb(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function saveCurrent(project: Project, factory?: IDBFactory): Promise<void> {
  const db = await openDb(factory);
  try {
    await tx(db, 'readwrite', (s) => s.put(serializeProject(project), CURRENT_KEY));
  } finally {
    db.close();
  }
}

export async function loadCurrent(factory?: IDBFactory): Promise<Project | null> {
  const db = await openDb(factory);
  try {
    const text = await tx<string | undefined>(db, 'readonly', (s) => s.get(CURRENT_KEY) as IDBRequest<string | undefined>);
    return text ? deserializeProject(text) : null;
  } finally {
    db.close();
  }
}

/** 復旧用スナップショット（古いものから削除）。 */
export async function saveSnapshot(project: Project, factory?: IDBFactory, now = new Date()): Promise<void> {
  const db = await openDb(factory);
  try {
    await tx(db, 'readwrite', (s) => s.put(serializeProject(project, now), SNAPSHOT_PREFIX + now.toISOString()));
    const keys = await tx<IDBValidKey[]>(db, 'readonly', (s) => s.getAllKeys());
    const snaps = keys.map(String).filter((k) => k.startsWith(SNAPSHOT_PREFIX)).sort();
    for (const k of snaps.slice(0, Math.max(0, snaps.length - MAX_SNAPSHOTS))) {
      await tx(db, 'readwrite', (s) => s.delete(k));
    }
  } finally {
    db.close();
  }
}

export async function listSnapshots(factory?: IDBFactory): Promise<string[]> {
  const db = await openDb(factory);
  try {
    const keys = await tx<IDBValidKey[]>(db, 'readonly', (s) => s.getAllKeys());
    return keys.map(String).filter((k) => k.startsWith(SNAPSHOT_PREFIX)).sort().reverse();
  } finally {
    db.close();
  }
}

export async function loadSnapshot(key: string, factory?: IDBFactory): Promise<Project | null> {
  const db = await openDb(factory);
  try {
    const text = await tx<string | undefined>(db, 'readonly', (s) => s.get(key) as IDBRequest<string | undefined>);
    return text ? deserializeProject(text) : null;
  } finally {
    db.close();
  }
}
