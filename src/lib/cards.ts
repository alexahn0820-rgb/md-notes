import type { Note } from '../types';
import { extractLinks } from './links';
import { folderOf, nfc, stemOf, titleOf } from './paths';
import { splitFrontmatter } from './frontmatter';
import { previewLine } from './search';

/**
 * 노트 카드: 노트 한 개를 한눈에 보는 요약 정보.
 * 지금은 기기 안에서 계산할 수 있는 값만 채운다. 나중에 AI가 만든 kb/notes.jsonl의
 * 요약·태그·개체를 같은 모양으로 덧붙일 수 있게 필드 이름을 맞춰 둔다.
 */
export interface NoteCard {
  path: string;
  title: string;
  folder: string;
  /** 속성의 created 값 (없으면 undefined) */
  created?: string;
  updatedAt: number;
  /** 지금은 본문 첫 줄. AI 요약이 생기면 그것으로 바꾼다 */
  summary: string;
  tags: string[];
  /** 이 노트가 링크하는 (실제로 있는) 노트 경로 */
  links: string[];
  /** 이 노트가 링크했지만 아직 없는 대상 */
  missing: string[];
  /** 이 노트를 링크하는 노트 경로 */
  backlinks: string[];
}

/** [[링크]] 대상을 경로로 찾는 함수. resolveLink와 같은 규칙을 색인으로 빠르게 처리한다 */
export function makeResolver(paths: string[]): (target: string) => string | undefined {
  const byStem = new Map<string, string>();
  const byTitle = new Map<string, string>();
  for (const p of paths) {
    const stem = stemOf(p).toLowerCase();
    if (!byStem.has(stem)) byStem.set(stem, p);
    const title = titleOf(p).toLowerCase();
    const prev = byTitle.get(title);
    if (!prev || p.length < prev.length) byTitle.set(title, p);
  }
  return (target) => {
    const t = nfc(target).replace(/\.md$/i, '').trim().toLowerCase();
    if (!t) return undefined;
    return byStem.get(t) ?? (t.includes('/') ? undefined : byTitle.get(t));
  };
}

const TAG_RE = /(?:^|[\s(])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;

/** 속성의 tags(목록 또는 쉼표)와 본문의 #태그를 모은다. 코드 안의 #은 무시한다 */
export function parseTags(meta: Record<string, string>, body: string): string[] {
  const raw: string[] = [];
  const fm = meta.tags ?? meta.tag;
  if (fm) {
    for (const t of fm.replace(/^\[|\]$/g, '').split(/[,\s]+/)) {
      const v = t.replace(/^["'#]+|["']+$/g, '').trim();
      if (v) raw.push(v);
    }
  }
  const text = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const m of text.matchAll(TAG_RE)) raw.push(m[1].replace(/[/-]+$/, ''));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw.map(nfc)) {
    const k = t.toLowerCase();
    if (t && !seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

interface Parsed {
  content: string;
  created?: string;
  summary: string;
  tags: string[];
  targets: string[];
}

// 편집 중에는 그 노트만 바뀌므로, 내용이 같은 노트는 다시 분석하지 않는다
const cache = new WeakMap<Note, Parsed>();

function parse(note: Note): Parsed {
  const hit = cache.get(note);
  if (hit && hit.content === note.content) return hit;
  const { meta, body } = splitFrontmatter(note.content);
  const parsed: Parsed = {
    content: note.content,
    created: meta.created || undefined,
    summary: previewLine(note.content),
    tags: parseTags(meta, body),
    targets: extractLinks(body),
  };
  cache.set(note, parsed);
  return parsed;
}

/** 삭제되지 않은 노트들의 카드를 만든다 (링크·백링크 포함) */
export function buildNoteCards(notes: Note[]): Map<string, NoteCard> {
  const resolve = makeResolver(notes.map((n) => n.path));
  const cards = new Map<string, NoteCard>();
  for (const note of notes) {
    const p = parse(note);
    const links = new Set<string>();
    const missing = new Set<string>();
    for (const t of p.targets) {
      const to = resolve(t);
      if (!to) missing.add(t);
      else if (to !== note.path) links.add(to);
    }
    cards.set(note.path, {
      path: note.path,
      title: titleOf(note.path),
      folder: folderOf(note.path),
      created: p.created,
      updatedAt: note.updatedAt,
      summary: p.summary,
      tags: p.tags,
      links: [...links],
      missing: [...missing],
      backlinks: [],
    });
  }
  for (const card of cards.values()) {
    for (const to of card.links) cards.get(to)?.backlinks.push(card.path);
  }
  return cards;
}
