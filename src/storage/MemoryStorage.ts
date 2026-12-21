import type { Note, StoredFile, SyncBase } from '../types';
import type { StorageAdapter } from './StorageAdapter';

/** 테스트용 메모리 저장소 */
export class MemoryStorage implements StorageAdapter {
  notes = new Map<string, Note>();
  bases = new Map<string, SyncBase>();
  settings = new Map<string, unknown>();
  files = new Map<string, StoredFile>();

  async listNotes(includeDeleted = false) {
    const all = [...this.notes.values()].map((n) => ({ ...n }));
    return includeDeleted ? all : all.filter((n) => !n.deleted);
  }
  async getNote(path: string) {
    const n = this.notes.get(path);
    return n && { ...n };
  }
  async putNote(note: Note) {
    this.notes.set(note.path, { ...note });
  }
  async removeNote(path: string) {
    this.notes.delete(path);
  }
  async listBases() {
    return [...this.bases.values()].map((b) => ({ ...b }));
  }
  async getBase(path: string) {
    const b = this.bases.get(path);
    return b && { ...b };
  }
  async putBase(base: SyncBase) {
    this.bases.set(base.path, { ...base });
  }
  async removeBase(path: string) {
    this.bases.delete(path);
  }
  async clearBases() {
    this.bases.clear();
  }
  async getFile(path: string) {
    const f = this.files.get(path);
    return f && { ...f };
  }
  async putFile(file: StoredFile) {
    this.files.set(file.path, { ...file });
  }
  async listFiles() {
    return [...this.files.values()].map((f) => ({ ...f }));
  }
  async getSetting<T>(key: string) {
    return this.settings.get(key) as T | undefined;
  }
  async setSetting<T>(key: string, value: T) {
    this.settings.set(key, value);
  }
}
