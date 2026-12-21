import type { Note } from '../types';
import { nfc, stemOf } from './paths';
import { splitFrontmatter } from './frontmatter';

export interface SearchHit {
  note: Note;
  snippet: string;
}

/** 공백으로 나눈 모든 단어가 제목이나 본문에 들어 있는 노트. 제목 일치가 먼저 온다 */
export function searchNotes(notes: Note[], query: string, tagsOf?: (note: Note) => string[]): SearchHit[] {
  const terms = nfc(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const hits: { hit: SearchHit; score: number }[] = [];
  for (const note of notes) {
    const title = nfc(stemOf(note.path)).toLowerCase();
    // 속성 영역(created: … 등)은 검색 대상에서 뺀다
    const text = nfc(splitFrontmatter(note.content).body);
    const body = text.toLowerCase();
    const tags = tagsOf ? tagsOf(note).map((t) => '#' + nfc(t).toLowerCase()) : [];
    const has = (t: string) => title.includes(t) || body.includes(t) || (t.startsWith('#') && tags.includes(t));
    if (!terms.every(has)) continue;
    const score = terms.filter((t) => title.includes(t)).length;
    hits.push({ hit: { note, snippet: snippetOf(text, body, terms) }, score });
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

/** 목록에 보여줄 첫 줄 */
export function previewLine(content: string): string {
  for (const line of splitFrontmatter(content).body.split('\n')) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return t.slice(0, 100);
  }
  return '';
}
