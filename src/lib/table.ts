/**
 * 마크다운 표 편집 (편집기와 무관한 순수 함수).
 * | 이름 | 나이 |
 * | --- | ---: |
 * | 철수 | 30 |
 */

const isRowText = (line: string) => line.trim().startsWith('|');

/** 줄 index가 들어 있는 표의 [시작, 끝) 줄 범위. 표가 아니면 null */
export function findTable(lines: string[], index: number): { start: number; end: number } | null {
  if (!isRowText(lines[index] ?? '')) return null;
  let start = index;
  while (start > 0 && isRowText(lines[start - 1])) start--;
  let end = index + 1;
  while (end < lines.length && isRowText(lines[end])) end++;
  // 머리줄 + 구분줄이 있어야 표
  if (end - start < 2 || !isSeparator(lines[start + 1])) return null;
  return { start, end };
}

/** "| a | b \| c |" → ["a", "b \| c"] (이스케이프된 |는 칸을 나누지 않는다) */
export function parseRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && t[i + 1] === '|') {
      cur += '\\|';
      i++;
    } else if (t[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

export function isSeparator(line: string | undefined): boolean {
  if (!line || !isRowText(line)) return false;
  return parseRow(line).every((c) => /^:?-{1,}:?$/.test(c));
}

/** 화면 폭: 한글·한자·전각은 2칸 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w +=
      (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff)
        ? 2
        : 1;
  }
  return w;
}

type Align = 'left' | 'center' | 'right' | 'none';
const alignOf = (sep: string): Align =>
  sep.startsWith(':') && sep.endsWith(':') ? 'center' : sep.endsWith(':') ? 'right' : sep.startsWith(':') ? 'left' : 'none';

function sepCell(a: Align, w: number) {
  const n = Math.max(3, w);
  if (a === 'center') return ':' + '-'.repeat(Math.max(1, n - 2)) + ':';
  if (a === 'right') return '-'.repeat(n - 1) + ':';
  if (a === 'left') return ':' + '-'.repeat(n - 1);
  return '-'.repeat(n);
}

function pad(s: string, w: number, a: Align) {
  const gap = w - displayWidth(s);
  if (gap <= 0) return s;
  if (a === 'right') return ' '.repeat(gap) + s;
  if (a === 'center') return ' '.repeat(Math.floor(gap / 2)) + s + ' '.repeat(Math.ceil(gap / 2));
  return s + ' '.repeat(gap);
}

/** 표 줄들(머리줄, 구분줄, 본문)을 칸 폭을 맞춰 다시 쓴다. 칸 수가 모자란 줄은 빈 칸을 채운다 */
export function formatTable(lines: string[]): string[] {
  const rows = lines.map(parseRow);
  const cols = Math.max(...rows.map((r) => r.length));
  const aligns: Align[] = Array.from({ length: cols }, (_, i) => alignOf(rows[1]?.[i] ?? '---'));
  const indent = /^\s*/.exec(lines[0])![0];
  const widths = Array.from({ length: cols }, (_, i) =>
    Math.max(3, ...rows.filter((_, r) => r !== 1).map((r) => displayWidth(r[i] ?? ''))),
  );
  return rows.map((r, ri) => {
    const cells = Array.from({ length: cols }, (_, i) => (ri === 1 ? sepCell(aligns[i], widths[i]) : pad(r[i] ?? '', widths[i], aligns[i])));
    return `${indent}| ${cells.join(' | ')} |`;
  });
}

/** 커서 위치(줄 안 글자 위치)가 몇 번째 칸인지 */
export function cellIndexAt(line: string, ch: number): number {
  const lead = line.length - line.trimStart().length;
  let n = -1;
  for (let i = lead; i < Math.min(ch, line.length); i++) {
    if (line[i] === '|' && line[i - 1] !== '\\') n++;
  }
  return Math.max(0, n);
}

export type TableOp = 'row' | 'col' | 'delrow' | 'delcol' | 'format';

/**
 * 표에 작업을 하고 맞춰 쓴 결과를 돌려준다.
 * @param table 표 줄들
 * @param row 커서가 있는 표 안 줄 번호 (0 = 머리줄)
 * @param col 커서가 있는 칸 번호
 * @returns 새 줄들과, 커서를 둘 줄·칸
 */
export function editTable(table: string[], row: number, col: number, op: TableOp): { lines: string[]; row: number; col: number } {
  const rows = table.map(parseRow);
  const cols = Math.max(...rows.map((r) => r.length));
  for (const r of rows) while (r.length < cols) r.push('');
  let cr = row;
  let cc = Math.min(col, cols - 1);
  if (op === 'row') {
    const at = Math.max(row, 1) + 1; // 머리줄·구분줄에서는 구분줄 아래에
    rows.splice(at, 0, Array(cols).fill(''));
    cr = at;
  } else if (op === 'col') {
    rows.forEach((r, i) => r.splice(cc + 1, 0, i === 1 ? '---' : ''));
    cc = cc + 1;
  } else if (op === 'delrow') {
    if (row >= 2) {
      rows.splice(row, 1);
      cr = Math.min(row, rows.length - 1);
      if (cr < 2 && rows.length > 2) cr = 2;
    }
  } else if (op === 'delcol') {
    if (cols > 1) {
      rows.forEach((r) => r.splice(cc, 1));
      cc = Math.min(cc, cols - 2);
    }
  }
  const lines = formatTable(rows.map((r) => `| ${r.join(' | ')} |`));
  return { lines, row: cr, col: cc };
}

/** 줄 안에서 n번째 칸 내용이 시작하는 글자 위치 */
export function cellStart(line: string, n: number): number {
  let seen = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && line[i - 1] !== '\\') {
      seen++;
      if (seen === n) return Math.min(line.length, i + 2);
    }
  }
  return line.length;
}

export const NEW_TABLE = '| 항목 | 내용 | 비고 |\n| --- | --- | --- |\n|  |  |  |\n';
