import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Note, StoredFile, SyncBase } from '../types';
import type { StorageAdapter } from './StorageAdapter';

interface Schema extends DBSchema {
  notes: { key: string; value: Note };
  bases: { key: string; value: SyncBase };
  settings: { key: string; value: unknown };
  files: { key: string; value: StoredFile };
}

export class IndexedDBStorage implements StorageAdapter {
  private db: Promise<IDBPDatabase<Schema>>;

  constructor(name = 'md-notes') {
    this.db = openDB<Schema>(name, 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          db.createObjectStore('notes', { keyPath: 'path' });
          db.createObjectStore('bases', { keyPath: 'path' });
          db.createObjectStore('settings');
        }
        // 2: 첨부 파일
        if (oldVersion < 2) db.createObjectStore('files', { keyPath: 'path' });
      },
    });
  }

  async listNotes(includeDeleted = false) {
    const all = await (await this.db).getAll('notes');
    return includeDeleted ? all : all.filter((n) => !n.deleted);
  }
  async getNote(path: string) {
    return (await this.db).get('notes', path);
  }
  async putNote(note: Note) {
    await (await this.db).put('notes', note);
  }
  async removeNote(path: string) {
    await (await this.db).delete('notes', path);
  }
  async listBases() {
    return (await this.db).getAll('bases');
  }
  async getBase(path: string) {
    return (await this.db).get('bases', path);
  }
  async putBase(base: SyncBase) {
    await (await this.db).put('bases', base);
  }
  async removeBase(path: string) {
    await (await this.db).delete('bases', path);
  }
  async clearBases() {
    await (await this.db).clear('bases');
  }
  async getFile(path: string) {
    return (await this.db).get('files', path);
  }
  async putFile(file: StoredFile) {
    await (await this.db).put('files', file);
  }
  async listFiles() {
    return (await this.db).getAll('files');
  }
  async getSetting<T>(key: string) {
    return (await (await this.db).get('settings', key)) as T | undefined;
  }
  async setSetting<T>(key: string, value: T) {
    await (await this.db).put('settings', value, key);
  }
}
