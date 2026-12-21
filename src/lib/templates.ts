import type { Note } from '../types';
import { newNoteContent, parseList, splitFrontmatter, updateFrontmatter, type PropValue } from './frontmatter';
import { titleOf } from './paths';

export interface Template {
  name: string;
  /** 사용자 템플릿이면 노트 경로 */
  path?: string;
  content: string;
}

/** 사용자 템플릿 폴더: 이 폴더의 노트가 템플릿 목록에 나온다 */
export const TEMPLATE_DIR = 'templates/';
export const DAILY_DIR = 'daily/';
/** 데일리 노트에 쓰는 사용자 템플릿 이름 (없으면 기본 템플릿) */
export const DAILY_TEMPLATE = '데일리';

export const BUILTIN_TEMPLATES: Template[] = [
  {
    name: '회의록',
    content: `---
type: 회의록
---

- 일시: {{date}} {{time}}
- 참석자:

## 논의

## 결정

## 할 일
- [ ] `,
  },
  {
    name: '아이디어',
    content: `---
type: 아이디어
---

## 핵심

## 왜 필요한가

## 다음 단계
- [ ] `,
  },
  {
    name: '자료',
    content: `---
type: 자료
---

- 출처:

## 요약

## 메모
`,
  },
  {
    name: DAILY_TEMPLATE,
    content: `---
type: 일지
---

## 오늘 할 일
- [ ]

## 기록

## 회고
`,
  },
];

const pad = (n: number) => String(n).padStart(2, '0');
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** {{date}} {{time}} {{title}} {{weekday}} 바꾸기 */
export function fillVars(text: string, vars: { date: Date; title: string }): string {
  const d = vars.date;
  return text
    .replace(/\{\{\s*date\s*\}\}/g, ymd(d))
    .replace(/\{\{\s*time\s*\}\}/g, `${pad(d.getHours())}:${pad(d.getMinutes())}`)
    .replace(/\{\{\s*weekday\s*\}\}/g, WEEK[d.getDay()])
    .replace(/\{\{\s*title\s*\}\}/g, vars.title);
}

/** 템플릿 → (속성, 본문). id·created는 새 노트 것으로 쓰므로 뺀다 */
export function splitTemplate(tpl: Template, vars: { date: Date; title: string }) {
  const { meta, body } = splitFrontmatter(fillVars(tpl.content, vars));
  const props: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k === 'id' || k === 'created' || !v) continue;
    props[k] = v.startsWith('[') ? parseList(v) : v;
  }
  return { props, body };
}

/** 템플릿으로 새 노트 내용 만들기. date는 {{date}} 등에 쓰고, 작성일은 createdAt(기본: date) */
export function contentFromTemplate(tpl: Template, title: string, date: Date, createdAt: Date = date): string {
  const { props, body } = splitTemplate(tpl, { date, title });
  return newNoteContent(body, createdAt, props);
}

/** 이미 있는 노트에 템플릿 넣기: 비어 있는 속성만 채우고, 본문은 돌려준다 */
export function mergeTemplateProps(content: string, tpl: Template, title: string, date: Date) {
  const { props, body } = splitTemplate(tpl, { date, title });
  const { meta } = splitFrontmatter(content);
  const fill: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(props)) if (!meta[k]) fill[k] = v;
  return { content: Object.keys(fill).length ? updateFrontmatter(content, fill) : content, body };
}

/** 기본 템플릿 + templates/ 폴더의 노트 (같은 이름이면 사용자 것이 우선) */
export function listTemplates(notes: Note[]): Template[] {
  const user = notes
    .filter((n) => n.path.startsWith(TEMPLATE_DIR))
    .map((n) => ({ name: titleOf(n.path), path: n.path, content: n.content }));
  const names = new Set(user.map((t) => t.name));
  return [...user, ...BUILTIN_TEMPLATES.filter((t) => !names.has(t.name))];
}

export const dailyPath = (d: Date) => `${DAILY_DIR}${ymd(d)}.md`;

/** daily/2026-12-21.md → 그 날짜 (데일리 노트가 아니면 undefined) */
export function dailyDate(path: string): Date | undefined {
  const m = /^daily\/(\d{4})-(\d{2})-(\d{2})\.md$/.exec(path);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : undefined;
}

export function shiftDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/** 데일리 노트 제목: "2026-12-21 (일)" 형식의 첫 줄 없이, 파일 이름이 날짜 */
export function dailyTitle(d: Date) {
  return `${ymd(d)} (${WEEK[d.getDay()]})`;
}

