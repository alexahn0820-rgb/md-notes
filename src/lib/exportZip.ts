import { strToU8, zipSync } from 'fflate';
import type { Note } from '../types';

export function buildZip(notes: Pick<Note, 'path' | 'content'>[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const n of notes) files[n.path] = strToU8(n.content);
  return zipSync(files);
}

export function exportZip(notes: Note[]) {
  const data = buildZip(notes);
  const blob = new Blob([data as BlobPart], { type: 'application/zip' });
  const d = new Date();
  const name = `md-notes-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
