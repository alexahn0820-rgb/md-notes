/** 노트 안의 할 일 "- [ ] 내용" */
export interface Task {
  /** 원문 전체에서의 줄 번호 (0부터) */
  line: number;
  text: string;
  done: boolean;
  /** "📅 2026-12-29" 또는 "due:2026-12-29" */
  due?: string;
}

// 인용(>) 안의 목록, -,*,+ 와 1. 1) 목록 모두. 마크다운 렌더러가 체크박스로 그리는 형태와 같다
const TASK_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s+)(.*)$/;
const DUE_RE = /(?:📅\s*|\bdue:\s*)(\d{4}-\d{2}-\d{2})/;
const FENCE_RE = /^\s*(```|~~~)/;

/** 코드 블록 밖의 할 일. 순서는 보기 화면의 체크박스 순서와 같다 */
export function extractTasks(content: string): Task[] {
  const out: Task[] = [];
  let fence: string | null = null;
  const lines = content.split('\n');
  // 속성 영역은 건너뛴다
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  for (; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE_RE.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = TASK_RE.exec(line);
    if (!m) continue;
    const text = m[4].trim();
    out.push({ line: i, text, done: m[2] !== ' ', due: DUE_RE.exec(text)?.[1] });
  }
  return out;
}

/** 해당 줄의 체크 상태를 바꾼다 */
export function toggleTaskLine(content: string, line: number, done?: boolean): string {
  const lines = content.split('\n');
  const m = TASK_RE.exec(lines[line] ?? '');
  if (!m) return content;
  const next = done ?? m[2] === ' ';
  lines[line] = `${m[1]}${next ? 'x' : ' '}${m[3]}${m[4]}`;
  return lines.join('\n');
}

/** 할 일 문장에서 날짜 표시를 뺀 보기용 글자 */
export function taskLabel(text: string): string {
  return text.replace(/\s*(?:📅\s*|\bdue:\s*)\d{4}-\d{2}-\d{2}/, '').trim();
}
