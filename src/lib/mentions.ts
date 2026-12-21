import { nfc } from './paths';

/** 본문에서 링크로 바꿀 수 있는 언급 한 곳 */
export interface Mention {
  /** 원문에서의 위치 */
  index: number;
  /** 원문에 쓰인 글자 (대소문자 그대로) */
  text: string;
  /** 링크 대상 노트 경로 */
  target: string;
  /** 대상의 제목 (별칭으로 찾았으면 [[제목|별칭]]으로 바꾼다) */
  title: string;
  line: number;
}

export interface MentionTerm {
  term: string;
  target: string;
  title: string;
}

// 링크, 코드, 주소, 속성 영역처럼 바꾸면 안 되는 구간
const SKIP_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)|```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|<[^>\n]+>/g;

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
const isHangul = (c: string | undefined) => !!c && /[\uAC00-\uD7A3]/.test(c);

/**
 * 링크로 걸 수 있는 언급을 찾는다.
 * - 한글로 끝나는 말은 조사가 붙어도 찾는다 ("김부장이" → 김부장)
 * - 앞뒤가 다른 글자에 붙어 있으면 건너뛴다 ("프로젝트A" 안의 "프로젝트"는 아님)
 * - 짧거나(2자 미만) 날짜·숫자뿐인 제목은 쓰지 않는다
 */
export function findMentions(content: string, terms: MentionTerm[]): Mention[] {
  const usable = terms
    .filter((t) => t.term.length >= 2 && !/^[\d\s\-:.]+$/.test(t.term))
    .sort((a, b) => b.term.length - a.term.length);
  if (!usable.length) return [];

  const text = nfc(content);
  const lower = text.toLowerCase();
  // 바꾸면 안 되는 구간 표시
  const blocked = new Uint8Array(text.length);
  for (const m of text.matchAll(SKIP_RE)) blocked.fill(1, m.index!, m.index! + m[0].length);

  const out: Mention[] = [];
  const taken = new Uint8Array(text.length);
  for (const t of usable) {
    const needle = nfc(t.term).toLowerCase();
    let from = 0;
    for (;;) {
      const i = lower.indexOf(needle, from);
      if (i < 0) break;
      from = i + 1;
      const end = i + needle.length;
      if (blocked[i] || blocked[end - 1] || taken[i] || taken[end - 1]) continue;
      if (isWordChar(text[i - 1])) continue;
      // 한글 단어 뒤에는 조사가 붙을 수 있으므로 허용, 그 외에는 단어 경계 필요
      if (isWordChar(text[end]) && !(isHangul(text[end - 1]) && isHangul(text[end]))) continue;
      taken.fill(1, i, end);
      out.push({
        index: i,
        text: text.slice(i, end),
        target: t.target,
        title: t.title,
        line: text.slice(0, i).split('\n').length - 1,
      });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** 찾은 언급들을 [[링크]]로 바꾼다 (뒤에서부터 바꿔 위치가 어긋나지 않게) */
export function linkMentions(content: string, mentions: Mention[]): string {
  let text = nfc(content);
  for (const m of [...mentions].sort((a, b) => b.index - a.index)) {
    const link = m.text.toLowerCase() === m.title.toLowerCase() ? `[[${m.text}]]` : `[[${m.title}|${m.text}]]`;
    text = text.slice(0, m.index) + link + text.slice(m.index + m.text.length);
  }
  return text;
}
