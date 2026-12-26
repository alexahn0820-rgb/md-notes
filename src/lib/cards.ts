import type { Note } from '../types';
import { extractLinks } from './links';
import { folderOf, nfc, stemOf, titleOf } from './paths';
import { parseList, splitFrontmatter } from './frontmatter';
import { extractTasks } from './tasks';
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
  /** 이 노트를 링크하는 노트 경로 (AI 위키는 빼고) */
  backlinks: string[];
  /** 이 노트를 근거로 쓴 AI 위키 문서 */
  wikiRefs: string[];

  // ---- 속성 (노트 맨 위) ----
  id?: string;
  /** 다른 이름: [[별칭]] 링크와 언급 찾기에 쓴다 */
  aliases: string[];
  /** 종류: 메모, 회의록, 아이디어, 할 일, 일지, 자료 … */
  type?: string;
  project?: string;
  people: string[];
  status?: string;
  /** 기한 YYYY-MM-DD */
  due?: string;
  pinned: boolean;
  /** ai: false 이면 AI 정리에서 제외 */
  aiExcluded: boolean;
  tasks: { open: number; done: number };

  // ---- AI가 만든 카드 (kb/notes.jsonl) ----
  /** AI 요약이 있으면 true. summary가 AI 요약으로 바뀐다 */
  aiSummary?: boolean;
  /** AI가 만든 뒤 노트가 바뀌었으면 true */
  aiStale?: boolean;
  entities: string[];
}

/** kb/notes.jsonl 한 줄 */
export interface AiCard {
  path: string;
  summary?: string;
  tags?: string[];
  type?: string;
  entities?: string[];
  /** AI가 처리한 원본의 GitHub blob sha */
  sha?: string;
}

/** [[링크]] 대상을 경로로 찾는 함수. resolveLink와 같은 규칙을 색인으로 빠르게 처리한다 */
export function makeResolver(
  paths: string[],
  aliases?: Map<string, string[]>,
): (target: string) => string | undefined {
  const byStem = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const byAlias = new Map<string, string>();
  for (const [p, list] of aliases ?? []) {
    for (const a of list) {
      const k = nfc(a).toLowerCase();
      if (k && !byAlias.has(k)) byAlias.set(k, p);
    }
  }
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
    return byStem.get(t) ?? (t.includes('/') ? undefined : (byTitle.get(t) ?? byAlias.get(t)));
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
  meta: Record<string, string>;
  summary: string;
  tags: string[];
  targets: string[];
  tasks: { open: number; done: number };
}

// 편집 중에는 그 노트만 바뀌므로, 내용이 같은 노트는 다시 분석하지 않는다
const cache = new WeakMap<Note, Parsed>();

function parse(note: Note): Parsed {
  const hit = cache.get(note);
  if (hit && hit.content === note.content) return hit;
  const { meta, body } = splitFrontmatter(note.content);
  const tasks = extractTasks(note.content);
  const parsed: Parsed = {
    content: note.content,
    meta,
    summary: previewLine(note.content),
    tags: parseTags(meta, body),
    targets: extractLinks(body),
    tasks: { open: tasks.filter((t) => !t.done).length, done: tasks.filter((t) => t.done).length },
  };
  cache.set(note, parsed);
  return parsed;
}

const yes = (v?: string) => /^(true|yes|1)$/i.test(v ?? '');

/**
 * 삭제되지 않은 노트들의 카드를 만든다 (링크·백링크 포함).
 * @param ai AI가 만든 카드. 있으면 요약·태그·개체를 덧붙인다
 * @param isFresh AI 카드가 지금 내용 기준인지 (아니면 aiStale 표시)
 */
export function buildNoteCards(
  notes: Note[],
  ai?: Map<string, AiCard>,
  isFresh?: (path: string, sha?: string) => boolean,
): Map<string, NoteCard> {
  const aliasMap = new Map<string, string[]>();
  for (const note of notes) {
    const list = parseList(parse(note).meta.aliases ?? parse(note).meta.alias);
    if (list.length) aliasMap.set(note.path, list);
  }
  const resolve = makeResolver(
    notes.map((n) => n.path),
    aliasMap,
  );
  const cards = new Map<string, NoteCard>();
  for (const note of notes) {
    const p = parse(note);
    const meta = p.meta;
    const links = new Set<string>();
    const missing = new Set<string>();
    for (const t of p.targets) {
      const to = resolve(t);
      if (!to) missing.add(t);
      else if (to !== note.path) links.add(to);
    }
    const card: NoteCard = {
      path: note.path,
      title: titleOf(note.path),
      folder: folderOf(note.path),
      created: meta.created || undefined,
      updatedAt: note.updatedAt,
      summary: p.summary,
      tags: p.tags,
      links: [...links],
      missing: [...missing],
      backlinks: [],
      wikiRefs: [],
      id: meta.id || undefined,
      aliases: aliasMap.get(note.path) ?? [],
      type: meta.type || undefined,
      project: meta.project || undefined,
      people: parseList(meta.people),
      status: meta.status || undefined,
      due: meta.due || undefined,
      pinned: yes(meta.pinned),
      aiExcluded: /^(false|no|0)$/i.test(meta.ai ?? ''),
      tasks: p.tasks,
      entities: [],
    };
    const a = ai?.get(note.path);
    if (a) {
      if (a.summary) {
        card.summary = a.summary;
        card.aiSummary = true;
      }
      const seen = new Set(card.tags.map((t) => t.toLowerCase()));
      for (const t of a.tags ?? []) if (!seen.has(t.toLowerCase())) card.tags.push(t);
      card.type ??= a.type;
      card.entities = a.entities ?? [];
      card.aiStale = isFresh ? !isFresh(note.path, a.sha) : false;
    }
    cards.set(note.path, card);
  }
  for (const card of cards.values()) {
    const wiki = card.path.startsWith('wiki/');
    for (const to of card.links) {
      const t = cards.get(to);
      if (!t) continue;
      if (wiki && !to.startsWith('wiki/')) t.wikiRefs.push(card.path);
      else t.backlinks.push(card.path);
    }
  }
  return cards;
}
