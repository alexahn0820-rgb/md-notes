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

const ANY_LINK_RE = /(!?)\[\[([^[\]\n]+?)\]\]/g;

/**
 * 이름이 바뀐 노트(oldPath → newPath)를 가리키는 [[링크]]와 ![[끼워 넣기]]를 새 이름으로 고친다.
 * - 별칭으로 건 링크([[김부장]]이 aliases로 연결된 경우)는 별칭이 그대로 유효하므로 두고,
 * - "#제목", "|보이는 글자"는 유지한다.
 * @param resolve 바뀌기 전의 경로 목록 기준으로 링크 대상을 찾는 함수
 * @param newTitleUnique 새 제목이 다른 노트와 겹치지 않으면 true (짧은 [[제목]]으로 쓴다)
 */
export function rewriteLinks(
  content: string,
  oldPath: string,
  newPath: string,
  resolve: (target: string) => string | undefined,
  newTitleUnique: boolean,
): string {
  const oldStem = stemOf(oldPath).toLowerCase();
  const oldTitle = titleOf(oldPath).toLowerCase();
  return content.replace(ANY_LINK_RE, (whole, bang: string, inner: string) => {
    const bar = inner.indexOf('|');
    const targetPart = bar >= 0 ? inner.slice(0, bar) : inner;
    const label = bar >= 0 ? inner.slice(bar) : '';
    const hash = targetPart.indexOf('#');
    const target = (hash >= 0 ? targetPart.slice(0, hash) : targetPart).trim();
    const heading = hash >= 0 ? targetPart.slice(hash) : '';
    if (!target || resolve(target) !== oldPath) return whole;
    const t = nfc(target).replace(/\.md$/i, '').toLowerCase();
    if (t !== oldStem && t !== oldTitle) return whole; // 별칭으로 건 링크
    const next = target.includes('/') || !newTitleUnique ? stemOf(newPath) : titleOf(newPath);
    return `${bang}[[${next}${heading}${label}]]`;
  });
}
