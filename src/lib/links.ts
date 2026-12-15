import type { Note } from '../types';
import { nfc, stemOf, titleOf } from './paths';

const WIKILINK_RE = /\[\[([^[\]\n]+?)\]\]/g;

/** "[[대상#제목|별칭]]"의 안쪽에서 대상만 꺼낸다 */
export function parseLinkTarget(inner: string): string {
  return nfc(inner.split('|')[0].split('#')[0].trim());
}

export function extractLinks(content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(WIKILINK_RE)) {
    const t = parseLinkTarget(m[1]);
    if (t) out.push(t);
  }
  return out;
}

/** 링크 대상을 실제 노트 경로로 찾는다. 전체 경로 일치 → 제목 일치(짧은 경로 우선) */
export function resolveLink(target: string, paths: string[]): string | undefined {
  const t = nfc(target).replace(/\.md$/i, '').trim().toLowerCase();
  if (!t) return undefined;
  const exact = paths.find((p) => stemOf(p).toLowerCase() === t);
  if (exact) return exact;
  if (t.includes('/')) return undefined;
  return paths
    .filter((p) => titleOf(p).toLowerCase() === t)
    .sort((a, b) => a.length - b.length)[0];
}

/** target 노트를 가리키는 다른 노트들 */
export function findBacklinks(targetPath: string, notes: Note[]): Note[] {
  const paths = notes.map((n) => n.path);
  return notes.filter(
    (n) => n.path !== targetPath && extractLinks(n.content).some((l) => resolveLink(l, paths) === targetPath),
  );
}
