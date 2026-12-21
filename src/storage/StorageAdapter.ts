import type { Note, StoredFile, SyncBase } from '../types';

/**
 * 기기 내 저장소 인터페이스.
 * 시제품은 IndexedDB, 출시 버전에서는 실제 파일 시스템(Electron/Capacitor)으로 교체한다.
 */
export interface StorageAdapter {
  listNotes(includeDeleted?: boolean): Promise<Note[]>;
  getNote(path: string): Promise<Note | undefined>;
  putNote(note: Note): Promise<void>;
  removeNote(path: string): Promise<void>;

  listBases(): Promise<SyncBase[]>;
  getBase(path: string): Promise<SyncBase | undefined>;
  putBase(base: SyncBase): Promise<void>;
  removeBase(path: string): Promise<void>;
  clearBases(): Promise<void>;

  /** 첨부 파일 */
  getFile(path: string): Promise<StoredFile | undefined>;
  putFile(file: StoredFile): Promise<void>;
  listFiles(): Promise<StoredFile[]>;

  getSetting<T>(key: string): Promise<T | undefined>;
  setSetting<T>(key: string, value: T): Promise<void>;
}
