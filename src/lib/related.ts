import type { NoteCard } from './cards';
import { splitFrontmatter } from './frontmatter';
import { plainText } from './search';

/**
 * 관련 노트 추천 (AI 없이 기기 안에서 계산).
 * - 같은 태그·사람·프로젝트·종류, 같은 노트를 함께 링크한 경우에 점수를 준다.
 * - 본문 단어는 TF-IDF 코사인 유사도로 비교한다 (흔한 단어는 낮게, 드문 단어는 높게).
 * - 이미 서로 링크된 노트는 정보 패널의 링크·백링크에 나오므로 뺀다.
 */

export interface Related {
  path: string;
  title: string;
  score: number;
  /** 왜 추천했는지 짧게 */
  reasons: string[];
}

/** 한국어 낱말 끝의 흔한 조사 (긴 것부터) */
const PARTICLES = ['에서는', '으로는', '에게서', '이라고', '에서', '에게', '한테', '으로', '까지', '부터', '처럼', '보다', '이나', '라고', '은', '는', '이', '가', '을', '를', '에', '의', '와', '과', '도', '로', '만', '랑'];
const STOP = new Set(['그리고', '하지만', '그래서', '그런데', '있다', '있는', '없는', '한다', '하는', '했다', '합니다', '있습니다', '것', '수', '등', '및', 'the', 'and', 'for', 'with', 'that', 'this', 'are', 'was', 'from', 'http', 'https', 'www', 'com']);

function stem(w: string): string {
  if (!/[가-힣]$/.test(w)) return w;
  for (const p of PARTICLES) {
    if (w.length - p.length >= 2 && w.endsWith(p)) return w.slice(0, -p.length);
  }
  return w;
}

/** 본문 → 낱말 목록 (속성·링크 기호·코드 제외) */
export function tokenize(content: string): string[] {
  const body = splitFrontmatter(content).body.replace(/```[\s\S]*?```/g, ' ');
  const text = plainText(body).toLowerCase();
  const out: string[] = [];
  for (const raw of text.match(/[가-힣a-z0-9]+/g) ?? []) {
    if (/^\d+$/.test(raw)) continue;
    const w = stem(raw);
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

interface Vec {
  content: string;
  tf: Map<string, number>;
}

/** 노트 내용이 바뀐 것만 다시 계산하도록 캐시를 받는다 */
export class RelatedIndex {
  private vecs = new Map<string, Vec>();

  /** notes 목록에 맞춰 캐시 갱신 */
  update(notes: { path: string; content: string }[]) {
    const seen = new Set<string>();
    for (const n of notes) {
      seen.add(n.path);
      const v = this.vecs.get(n.path);
      if (v && v.content === n.content) continue;
      const tf = new Map<string, number>();
      for (const w of tokenize(n.content)) tf.set(w, (tf.get(w) ?? 0) + 1);
      this.vecs.set(n.path, { content: n.content, tf });
    }
    for (const p of [...this.vecs.keys()]) if (!seen.has(p)) this.vecs.delete(p);
  }

  /** path와 관련된 노트 상위 limit개 */
  find(path: string, cards: Map<string, NoteCard>, limit = 6): Related[] {
    const me = cards.get(path);
    const mine = this.vecs.get(path);
    if (!me || !mine) return [];
    const N = this.vecs.size;
    const df = new Map<string, number>();
    for (const v of this.vecs.values()) for (const w of v.tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);
    const idf = (w: string) => Math.log((N + 1) / ((df.get(w) ?? 0) + 1)) + 1;
    const weigh = (tf: Map<string, number>) => {
      const m = new Map<string, number>();
      let norm = 0;
      for (const [w, c] of tf) {
        // 한 노트에만 나오는 낱말은 비교에 쓸모가 없다
        if ((df.get(w) ?? 0) < 2) continue;
        const x = (1 + Math.log(c)) * idf(w);
        m.set(w, x);
        norm += x * x;
      }
      return { m, norm: Math.sqrt(norm) };
    };
    const a = weigh(mine.tf);
    const linked = new Set([...me.links, ...me.backlinks, path]);
    const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
    const myTags = lower(me.tags);
    const myPeople = lower(me.people);
    const myLinks = new Set(me.links);

    const out: Related[] = [];
    for (const [p, c] of cards) {
      if (linked.has(p) || p.startsWith('templates/') || p.startsWith('wiki/')) continue;
      const v = this.vecs.get(p);
      if (!v) continue;
      const reasons: string[] = [];
      let score = 0;

      const tags = c.tags.filter((t) => myTags.has(t.toLowerCase()));
      if (tags.length) {
        score += 0.25 * tags.length;
        reasons.push(tags.slice(0, 3).map((t) => '#' + t).join(' '));
      }
      const people = c.people.filter((x) => myPeople.has(x.toLowerCase()));
      if (people.length) {
        score += 0.3 * people.length;
        reasons.push(people.slice(0, 2).join(', '));
      }
      if (me.project && c.project && me.project.toLowerCase() === c.project.toLowerCase()) {
        score += 0.3;
        reasons.push(`프로젝트 ${c.project}`);
      }
      const common = c.links.filter((l) => myLinks.has(l));
      if (common.length) {
        score += 0.2 * common.length;
        reasons.push(`함께 링크: ${common.slice(0, 2).map((l) => cards.get(l)?.title ?? l).join(', ')}`);
      }

      if (a.norm > 0) {
        const b = weigh(v.tf);
        if (b.norm > 0) {
          let dot = 0;
          const shared: [string, number][] = [];
          for (const [w, x] of a.m) {
            const y = b.m.get(w);
            if (y) {
              dot += x * y;
              shared.push([w, x * y]);
            }
          }
          const cos = dot / (a.norm * b.norm);
          if (cos > 0.08) {
            score += cos;
            shared.sort((s, t) => t[1] - s[1]);
            reasons.push('비슷한 낱말: ' + shared.slice(0, 3).map(([w]) => w).join(', '));
          }
        }
      }
      if (score >= 0.2) out.push({ path: p, title: c.title, score, reasons });
    }
    return out.sort((x, y) => y.score - x.score || x.title.localeCompare(y.title)).slice(0, limit);
  }
}
