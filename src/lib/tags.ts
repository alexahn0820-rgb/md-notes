import type { NoteCard } from './cards';
import { parseList, splitFrontmatter, updateFrontmatter } from './frontmatter';

/** 태그와 그 태그가 달린 노트 수 (많은 순) */
export function tagCounts(cards: Iterable<NoteCard>): { tag: string; count: number }[] {
  const map = new Map<string, { tag: string; count: number }>();
  for (const c of cards) {
    for (const t of c.tags) {
      const k = t.toLowerCase();
      const e = map.get(k);
      if (e) e.count++;
      else map.set(k, { tag: t, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 태그 이름 바꾸기 (합치기 포함): 속성의 tags와 본문의 #태그, 하위 태그(#from/xx)까지.
 * 코드 블록과 `코드` 안은 건드리지 않는다.
 */
export function renameTag(content: string, from: string, to: string): string {
  const f = from.replace(/^#/, '').toLowerCase();
  const t = to.replace(/^#/, '').trim();
  if (!f || !t) return content;
  const swap = (tag: string) => {
    const k = tag.toLowerCase();
    if (k === f) return t;
    if (k.startsWith(f + '/')) return t + tag.slice(f.length);
    return tag;
  };

  // 1) 속성의 tags
  let out = content;
  const { meta } = splitFrontmatter(content);
  const key = meta.tags !== undefined ? 'tags' : meta.tag !== undefined ? 'tag' : null;
  if (key) {
    const list = parseList(meta[key]).map((x) => x.replace(/^#/, ''));
    const next = [...new Set(list.map(swap))];
    if (next.join('\n') !== list.join('\n')) out = updateFrontmatter(out, { [key]: next });
  }

  // 2) 본문의 #태그 (코드 구간 제외)
  const re = new RegExp(`(^|[\\s(])#(${esc(f)})(?=$|[\\s.,!?)\\]/:;])`, 'giu');
  return out
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(re, (_m, pre: string) => `${pre}#${t}`)))
    .join('');
}
