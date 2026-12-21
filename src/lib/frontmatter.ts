/**
 * 노트 맨 위의 속성 영역(frontmatter):
 *   ---
 *   created: 2026-12-20T15:30:00+09:00
 *   ---
 * .md 파일 안에 들어 있어서 GitHub에도 그대로 올라가고, 옵시디언 등 다른 도구와 AI도 읽을 수 있다.
 */
const FM = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export interface Frontmatter {
  /** 단순한 "키: 값" 줄만 읽는다 */
  meta: Record<string, string>;
  /** 속성 영역을 뺀 본문 */
  body: string;
}

export function splitFrontmatter(content: string): Frontmatter {
  const m = FM.exec(content);
  if (!m) return { meta: {}, body: content };
  const meta: Record<string, string> = {};
  let last = '';
  for (const line of m[1].split(/\r?\n/)) {
    // 옵시디언식 목록:  tags:\n  - 회의\n  - 계약  →  "회의, 계약"
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && last) {
      meta[last] = meta[last] ? `${meta[last]}, ${item[1].trim()}` : item[1].trim();
      continue;
    }
    const i = line.indexOf(':');
    if (i > 0) {
      last = line.slice(0, i).trim();
      meta[last] = line.slice(i + 1).trim();
    }
  }
  // 속성 영역 뒤에 띄운 빈 줄 하나는 본문에 넣지 않는다
  return { meta, body: content.slice(m[0].length).replace(/^\r?\n/, '') };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 기기 시간대 기준 ISO 형식: 2026-12-20T15:30:00+09:00 */
export function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** 새 노트 내용 앞에 작성일 속성을 붙인다 */
export function withCreated(body: string, d: Date): string {
  return `---\ncreated: ${localIso(d)}\n---\n\n${body}`;
}

/** "2026-12-20T15:30:00+09:00" → "2026-12-20 15:30" (형식이 다르면 그대로) */
export function displayDate(value: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  return m ? `${m[1]} ${m[2]}` : value;
}
