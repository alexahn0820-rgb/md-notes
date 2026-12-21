/** 노트 안의 제목(#) 목록 */
export interface Heading {
  level: number;
  text: string;
  /** 원문 전체에서의 줄 번호 (0부터) */
  line: number;
  /** 보기 화면에서 쓰는 id */
  id: string;
}

const FENCE_RE = /^\s*(```|~~~)/;

/** 제목 글자 → 보기 화면의 요소 id. 링크 [[노트#제목]]의 "제목"도 같은 규칙으로 찾는다 */
export function headingId(text: string): string {
  return (
    'h-' +
    text
      .normalize('NFC')
      .toLowerCase()
      .replace(/[*_`~[\]()<>]/g, '')
      .trim()
      .replace(/\s+/g, '-')
  );
}

export function extractHeadings(content: string): Heading[] {
  const lines = content.split('\n');
  const out: Heading[] = [];
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const f = FENCE_RE.exec(lines[i]);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (m) out.push({ level: m[1].length, text: m[2], line: i, id: headingId(m[2]) });
  }
  return out;
}
