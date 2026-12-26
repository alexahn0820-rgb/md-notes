import { strToU8, zipSync } from 'fflate';
import type { Note } from '../types';

/** 백업 zip 안에서 앱 데이터를 두는 폴더 (점 폴더라 다른 노트 앱은 무시한다) */
export const BACKUP_DIR = '.md-notes';

export function buildZip(notes: Pick<Note, 'path' | 'content'>[]): Uint8Array {
  return buildBackup({ notes });
}

export interface BackupInput {
  notes: Pick<Note, 'path' | 'content'>[];
  /** 첨부 파일 (attachments/…) */
  files?: { path: string; bytes: Uint8Array }[];
  /** 앱 데이터: 이름 → 값 (.md-notes/이름.json). 토큰 같은 비밀은 넣지 않는다 */
  data?: Record<string, unknown>;
}

/** 전체 백업: 노트 + 첨부 + 앱 데이터(휴지통, 저장한 검색) */
export function buildBackup({ notes, files = [], data = {} }: BackupInput): Uint8Array {
  const out: Record<string, Uint8Array> = {};
  for (const n of notes) out[n.path] = strToU8(n.content);
  // 이미지는 이미 압축돼 있어 다시 압축하지 않는다
  for (const f of files) out[f.path] = f.bytes;
  const entries = Object.entries(data).filter(([, v]) => v != null);
  if (entries.length || files.length) {
    const info = { app: 'MD 노트', version: 1, createdAt: new Date().toISOString(), notes: notes.length, files: files.length };
    out[`${BACKUP_DIR}/backup.json`] = strToU8(JSON.stringify(info, null, 2));
    for (const [k, v] of entries) out[`${BACKUP_DIR}/${k}.json`] = strToU8(JSON.stringify(v, null, 2));
  }
  return zipSync(out, { level: 6 });
}

export function backupName(d = new Date()) {
  return `md-notes-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.zip`;
}

export function download(data: Uint8Array, name: string) {
  const blob = new Blob([data as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
