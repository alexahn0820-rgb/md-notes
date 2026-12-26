export const nfc = (s: string) => s.normalize('NFC');

export function titleOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/i, '');
}

export function folderOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** 확장자를 뺀 경로 ("폴더/제목") */
export function stemOf(path: string): string {
  return path.replace(/\.md$/i, '');
}

// 파일 이름과 [[링크]]에서 문제를 일으키는 문자
const BAD = /[\\:*?"<>|#^[\]]/g;

/** 사용자가 입력한 "폴더/제목"을 안전한 노트 경로로 바꾼다. 쓸 수 없으면 null */
export function toNotePath(input: string): string | null {
  const parts = nfc(input)
    .trim()
    .replace(/\.md$/i, '')
    .split('/')
    .map((p) => p.replace(BAD, '').trim())
    .filter(Boolean);
  if (!parts.length) return null;
  if (parts.some((p) => p.startsWith('.'))) return null;
  return parts.join('/') + '.md';
}

export function uniquePath(desired: string, exists: (p: string) => boolean): string {
  if (!exists(desired)) return desired;
  const stem = stemOf(desired);
  for (let i = 2; ; i++) {
    const p = `${stem} ${i}.md`;
    if (!exists(p)) return p;
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 빠른 메모 경로: "inbox/2026-12-20 1530.md" */
export function quickMemoPath(date: Date, exists: (p: string) => boolean): string {
  const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`;
  return uniquePath(`inbox/${d}.md`, exists);
}

/** "제목 (충돌 2026-12-15 1530).md" */
export function conflictPath(path: string, date: Date, exists: (p: string) => boolean): string {
  const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`;
  return uniquePath(`${stemOf(path)} (충돌 ${d}).md`, exists);
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
/** 이미지 첨부 경로인지 */
export const isImagePath = (p: string) => IMAGE_EXT.test(p.split(/[?#]/)[0]);

/** AI가 만든 위키 문서 (wiki/…) */
export const isWikiPath = (p: string) => p.startsWith('wiki/');
/** 위키 문서 경로: 주제 이름 → wiki/<이름> (위키).md (my-notes의 tools/kb.mjs와 같은 규칙) */
export const wikiPathOf = (name: string) =>
  `wiki/${name.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)} (위키).md`;
