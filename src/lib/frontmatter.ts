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

/** 작성일 속성만 붙인다 (예전 형식. 새 노트는 newNoteContent를 쓴다) */
export function withCreated(body: string, d: Date): string {
  return `---\ncreated: ${localIso(d)}\n---\n\n${body}`;
}

/** "2026-12-20T15:30:00+09:00" → "2026-12-20 15:30" (형식이 다르면 그대로) */
export function displayDate(value: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  return m ? `${m[1]} ${m[2]}` : value;
}

/** "a, b" 또는 "[a, "b"]" → ["a", "b"] */
export function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((v) => v.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
}

export type PropValue = string | string[] | boolean | null;

const needsQuote = (v: string) => /^[\s\-?:,[\]{}#&*!|>'"%@`]|: |\s#|^(true|false|null|yes|no)$/i.test(v);
const quote = (v: string) => (needsQuote(v) ? JSON.stringify(v) : v);

function formatValue(v: Exclude<PropValue, null>): string {
  if (Array.isArray(v)) return `[${v.map(quote).join(', ')}]`;
  if (typeof v === 'boolean') return String(v);
  return quote(v);
}

/**
 * 속성 값을 바꾼다. null이면 지운다. 다른 줄(주석, 순서, 모르는 키)은 그대로 둔다.
 * 속성 영역이 없으면 새로 만든다.
 */
export function updateFrontmatter(content: string, updates: Record<string, PropValue>): string {
  const m = FM.exec(content);
  const lines = m ? m[1].split(/\r?\n/) : [];
  const rest = m ? content.slice(m[0].length) : content.length ? `\n${content}` : '';

  for (const [key, value] of Object.entries(updates)) {
    // key: 줄과 그 아래 "  - 항목" 줄들을 찾는다
    let start = -1;
    let end = -1;
    for (let i = 0; i < lines.length; i++) {
      const k = lines[i].slice(0, lines[i].indexOf(':')).trim();
      if (lines[i].indexOf(':') > 0 && k === key && !/^\s/.test(lines[i])) {
        start = i;
        end = i + 1;
        while (end < lines.length && /^\s*-\s+/.test(lines[end])) end++;
        break;
      }
    }
    const empty = value === null || value === '' || (Array.isArray(value) && !value.length);
    if (empty) {
      if (start >= 0) lines.splice(start, end - start);
      continue;
    }
    const line = `${key}: ${formatValue(value as Exclude<PropValue, null>)}`;
    if (start >= 0) lines.splice(start, end - start, line);
    else lines.push(line);
  }
  if (!lines.length) return rest.replace(/^\r?\n/, '');
  return `---\n${lines.join('\n')}\n---\n${rest}`;
}

/** 이름을 바꿔도 변하지 않는 노트 식별자. 시간순으로 정렬된다: 20261221-k3f9q2 */
export function newId(d = new Date()): string {
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${rand}`;
}

/** 새 노트 내용: id·작성일(+추가 속성) 뒤에 본문 */
export function newNoteContent(body: string, d: Date, props: Record<string, PropValue> = {}): string {
  return updateFrontmatter(`---\nid: ${newId(d)}\ncreated: ${localIso(d)}\n---\n\n${body}`, props);
}
