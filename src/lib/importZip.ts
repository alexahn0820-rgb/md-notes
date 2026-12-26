import { strFromU8, unzipSync } from 'fflate';
import { stemOf, toNotePath, uniquePath } from './paths';
import { BACKUP_DIR } from './exportZip';

const ATTACHMENT = /^attachments\/[^/]+\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export interface ImportPlan {
  /** 새로 저장할 노트 (경로가 겹치면 이미 새 이름으로 바뀐 상태) */
  notes: { path: string; content: string }[];
  /** 그중 경로가 겹쳐서 이름을 바꾼 수 */
  renamed: number;
  /** 같은 경로에 같은 내용이 이미 있어서 건너뛴 수 */
  duplicates: number;
  /** .md가 아니거나 쓸 수 없는 이름이라 건너뛴 파일 수 */
  skipped: number;
  /** 되살릴 첨부 (이미 있는 경로는 뺀 상태) */
  files: { path: string; bytes: Uint8Array }[];
  /** MD 노트 백업의 앱 데이터 (.md-notes/이름.json) */
  data: Record<string, unknown>;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
let cp949: TextDecoder | null | undefined;

/** UTF-8 표시가 없는 파일 이름: UTF-8로 읽어 보고, 안 되면 옛 Windows 한글(CP949)로 읽는다 */
function decodeName(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    if (cp949 === undefined) {
      try {
        cp949 = new TextDecoder('euc-kr');
      } catch {
        cp949 = null;
      }
    }
    return cp949 ? cp949.decode(bytes) : String.fromCharCode(...bytes);
  }
}

function isIgnored(name: string): boolean {
  return name.split('/').some((part) => part === '__MACOSX' || part.startsWith('.'));
}

/**
 * zip 파일 안의 .md 파일을 노트로 바꾼다. 기존 노트는 절대 덮어쓰지 않는다.
 * @param existing 지금 있는 (삭제되지 않은) 노트의 경로와 내용
 */
export function planZipImport(
  data: Uint8Array,
  existing: Map<string, string>,
  existingFiles: Set<string> = new Set(),
): ImportPlan {
  const files = unzipSync(data, {
    filter: (f) => !f.name.endsWith('/'),
    filenameDecoder: decodeName,
  });

  const taken = new Set(existing.keys());
  const plan: ImportPlan = { notes: [], renamed: 0, duplicates: 0, skipped: 0, files: [], data: {} };

  for (const [rawName, bytes] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const name = rawName.replace(/\\/g, '/');
    const meta = new RegExp(`^${BACKUP_DIR}/([a-zA-Z-]+)\\.json$`).exec(name);
    if (meta) {
      try {
        plan.data[meta[1]] = JSON.parse(strFromU8(bytes));
      } catch {
        plan.skipped++;
      }
      continue;
    }
    if (ATTACHMENT.test(name)) {
      if (!existingFiles.has(name)) plan.files.push({ path: name, bytes });
      continue;
    }
    const path = /\.md$/i.test(name) && !isIgnored(name) ? toNotePath(name.replace(/\\/g, '/')) : null;
    if (!path) {
      plan.skipped++;
      continue;
    }
    const content = strFromU8(bytes).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

    let target = path;
    if (taken.has(path)) {
      if (existing.get(path) === content) {
        plan.duplicates++;
        continue;
      }
      target = uniquePath(`${stemOf(path)} (가져옴).md`, (p) => taken.has(p));
      plan.renamed++;
    }
    taken.add(target);
    plan.notes.push({ path: target, content });
  }
  return plan;
}
