import type { Note } from '../types';
import { nfc, stemOf } from './paths';
import { splitFrontmatter } from './frontmatter';
import type { NoteCard } from './cards';

export interface SearchHit {
  note: Note;
  snippet: string;
  /** 강조 표시할 글자들 */
  terms: string[];
}

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

/** 한글 음절을 초성으로: "회의록" → "ㅎㅇㄹ" (다른 글자는 그대로) */
export function toChosung(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    out += c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch;
  }
  return out;
}
const isChosung = (s: string) => /^[ㄱ-ㅎ]+$/.test(s);

export interface ParsedQuery {
  /** 제목·본문에 모두 있어야 하는 말 */
  terms: string[];
  /** 있으면 안 되는 말 */
  excludes: string[];
  /** key:value 조건 (key는 소문자) */
  filters: { key: string; value: string; negate: boolean }[];
}

const FILTER_KEYS = new Set([
  'type', 'project', 'status', 'people', 'person', 'tag', 'path', 'folder', 'is', 'has', 'after', 'before', 'title',
]);

/**
 * 검색어 해석.
 *   회의 "단가 인하" -보류 #계약 type:회의록 project:A people:김철수
 *   path:inbox is:pinned has:task has:due after:2026-12-01 before:2026-12-31
 */
export function parseQuery(query: string): ParsedQuery {
  const q: ParsedQuery = { terms: [], excludes: [], filters: [] };
  const re = /(-?)(?:([a-zA-Z]+):)?(?:"([^"]*)"|(\S+))/g;
  for (const m of nfc(query).matchAll(re)) {
    const negate = m[1] === '-';
    const key = m[2]?.toLowerCase();
    const value = (m[3] ?? m[4] ?? '').toLowerCase();
    if (!value) continue;
    if (key && FILTER_KEYS.has(key)) {
      q.filters.push({ key: key === 'person' ? 'people' : key === 'folder' ? 'path' : key, value, negate });
    } else if (!key && value.startsWith('#') && value.length > 1) {
      q.filters.push({ key: 'tag', value: value.slice(1), negate });
    } else {
      const text = key ? `${m[2]}:${value}` : value;
      (negate ? q.excludes : q.terms).push(text.toLowerCase());
    }
  }
  return q;
}

const dateOf = (card: NoteCard | undefined, note: Note) =>
  card?.created?.slice(0, 10) ?? new Date(note.updatedAt).toISOString().slice(0, 10);

function matchFilter(f: ParsedQuery['filters'][number], note: Note, card: NoteCard | undefined): boolean {
  const v = f.value;
  const has = (s?: string) => !!s && s.toLowerCase().includes(v);
  switch (f.key) {
    case 'tag':
      return !!card?.tags.some((t) => {
        const x = t.toLowerCase();
        return x === v || x.startsWith(v + '/');
      });
    case 'type':
      return has(card?.type);
    case 'project':
      return has(card?.project);
    case 'status':
      return has(card?.status);
    case 'people':
      return !!card?.people.some((p) => p.toLowerCase().includes(v));
    case 'path':
      return note.path.toLowerCase().includes(v);
    case 'title':
      return stemOf(note.path).toLowerCase().includes(v);
    case 'is':
      if (v === 'pinned') return !!card?.pinned;
      if (v === 'orphan') return !!card && !card.links.length && !card.backlinks.length;
      if (v === 'stale') return !!card?.aiStale;
      return false;
    case 'has':
      if (v === 'task') return !!card && card.tasks.open > 0;
      if (v === 'due') return !!card?.due;
      if (v === 'link') return !!card?.links.length;
      if (v === 'tag') return !!card?.tags.length;
      return false;
    case 'after':
      return dateOf(card, note) >= v;
    case 'before':
      return dateOf(card, note) <= v;
    default:
      return true;
  }
}

/**
 * 검색. 글자는 제목·본문(속성 영역 제외)에서 찾고, 조건은 노트 카드로 거른다.
 * 제목에 많이 맞을수록, 고정한 노트일수록 앞에 온다.
 */
export function searchNotes(notes: Note[], query: string, cards?: Map<string, NoteCard>): SearchHit[] {
  const q = parseQuery(query);
  if (!q.terms.length && !q.excludes.length && !q.filters.length) return [];
  const hits: { hit: SearchHit; score: number }[] = [];
  for (const note of notes) {
    const card = cards?.get(note.path);
    const titleRaw = nfc(stemOf(note.path));
    const title = titleRaw.toLowerCase();
    const titleCho = toChosung(titleRaw);
    const text = nfc(splitFrontmatter(note.content).body);
    const body = text.toLowerCase();
    const aliases = (card?.aliases ?? []).map((a) => a.toLowerCase());
    const inTitle = (t: string) =>
      title.includes(t) || aliases.some((a) => a.includes(t)) || (isChosung(t) && titleCho.includes(t));
    if (!q.terms.every((t) => inTitle(t) || body.includes(t))) continue;
    if (q.excludes.some((t) => title.includes(t) || body.includes(t))) continue;
    if (!q.filters.every((f) => matchFilter(f, note, card) !== f.negate)) continue;
    const score = q.terms.filter(inTitle).length * 2 + (card?.pinned ? 1 : 0);
    const snippet = q.terms.length ? snippetOf(text, body, q.terms) : card?.summary ?? previewLine(note.content);
    hits.push({ hit: { note, snippet, terms: q.terms.filter((t) => !isChosung(t)) }, score });
  }
  hits.sort((a, b) => b.score - a.score || b.hit.note.updatedAt - a.hit.note.updatedAt);
  return hits.map((h) => h.hit);
}

function snippetOf(content: string, lower: string, terms: string[]): string {
  const idx = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0);
  if (!idx.length) return previewLine(content);
  const at = Math.min(...idx);
  const start = Math.max(0, at - 30);
  const text = content.slice(start, at + 70).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + text;
}

/** 마크다운 기호를 빼고 읽을 글자만: [[a|b]] → b, **굵게** → 굵게, ![[그림]] → (그림) */
export function plainText(s: string): string {
  return s
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '(첨부)')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]#|]+)(?:#[^\]]*)?\]\]/g, (_m, t: string) => t.split('/').pop()!)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^>\s*(?:\[![a-z]+\]\s*)?/i, '');
}

/** 목록에 보여줄 첫 줄 */
export function previewLine(content: string): string {
  for (const line of splitFrontmatter(content).body.split('\n')) {
    const t = plainText(line.replace(/^#+\s*/, '')).trim();
    if (t) return t.slice(0, 100);
  }
  return '';
}
