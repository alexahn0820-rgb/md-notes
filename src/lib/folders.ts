import { folderOf, stemOf, titleOf, toNotePath, uniquePath } from './paths';
import { parseLinkTarget } from './links';

/** 앱이나 AI 정리가 이름으로 찾아 쓰는 폴더. 이름을 바꾸면 기능이 끊기므로 바꾸지 못하게 한다 */
export const FIXED_FOLDERS = new Set(['inbox', 'daily', 'templates', 'wiki', 'private']);

export const isInside = (path: string, folder: string) => path.startsWith(folder + '/');

/** 사용자가 입력한 폴더 이름("업무/회의")을 안전한 경로로. 쓸 수 없으면 null */
export function toFolderPath(input: string): string | null {
  const p = toNotePath(input);
  return p && stemOf(p);
}

export const joinPath = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** private 폴더에서 밖으로 나가는 이동인지 */
export const leavesPrivate = (from: string, to: string) => isInside(from, 'private') && !isInside(to, 'private');

/** 폴더를 parent 안으로 옮길 수 있는지 (제자리, 자기 안, 고정 폴더, AI 위키는 안 된다) */
export function canMoveFolder(dir: string, parent: string): boolean {
  if (FIXED_FOLDERS.has(dir) || isInside(dir, 'wiki')) return false;
  if (parent === folderOf(dir) || parent === dir || isInside(parent, dir)) return false;
  return joinPath(parent, dir.slice(dir.lastIndexOf('/') + 1)).split('/')[0] !== 'wiki';
}

/** 노트 경로와 빈 폴더에서 모든 폴더(상위 폴더 포함)를 모은다 */
export function collectFolders(paths: string[], empty: string[] = []): string[] {
  const s = new Set<string>();
  const add = (f: string) => {
    for (; f && !s.has(f); f = folderOf(f)) s.add(f);
  };
  for (const p of paths) add(folderOf(p));
  empty.forEach(add);
  return [...s].sort((a, b) => a.localeCompare(b, 'ko'));
}

export interface FolderNode<T> {
  path: string;
  name: string;
  folders: FolderNode<T>[];
  /** 이 폴더에 바로 든 노트 (받은 순서 유지) */
  notes: T[];
  /** 하위 폴더까지 합친 노트 수 */
  count: number;
}

export function buildTree<T extends { path: string }>(notes: T[], folders: string[]): FolderNode<T> {
  const root: FolderNode<T> = { path: '', name: '', folders: [], notes: [], count: 0 };
  const byPath = new Map([['', root]]);
  const nodeOf = (path: string): FolderNode<T> => {
    let n = byPath.get(path);
    if (!n) {
      n = { path, name: path.slice(path.lastIndexOf('/') + 1), folders: [], notes: [], count: 0 };
      byPath.set(path, n);
      nodeOf(folderOf(path)).folders.push(n);
    }
    return n;
  };
  folders.forEach(nodeOf);
  for (const note of notes) nodeOf(folderOf(note.path)).notes.push(note);
  const finish = (n: FolderNode<T>): number => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    n.count = n.notes.length + n.folders.reduce((sum, f) => sum + finish(f), 0);
    return n.count;
  };
  finish(root);
  return root;
}

/** 옮길 노트의 새 경로를 정한다. 같은 이름이 있으면 번호를 붙인다. 제자리인 것은 뺀다 */
export function planMoves(wanted: [from: string, to: string][], paths: string[]): Map<string, string> {
  const moves = wanted.filter(([from, to]) => from !== to);
  const leaving = new Set(moves.map(([from]) => from));
  const taken = new Set(paths.filter((p) => !leaving.has(p)));
  const out = new Map<string, string>();
  for (const [from, to] of moves) {
    const next = uniquePath(to, (p) => taken.has(p));
    taken.add(next);
    out.set(from, next);
  }
  return out;
}

const ANY_LINK_RE = /(!?)\[\[([^[\]\n]+?)\]\]/g;

/**
 * 노트 여러 개를 한꺼번에 옮긴 뒤에도 모든 링크가 원래 가리키던 노트를 가리키게 고친다.
 * 옮긴 뒤에도 그대로 통하는 링크는 건드리지 않는다.
 * @param before 옮기기 전 기준으로 대상을 찾는 함수
 * @param after 옮긴 뒤 기준으로 대상을 찾는 함수
 */
export function relinkMoved(
  content: string,
  moves: Map<string, string>,
  before: (target: string) => string | undefined,
  after: (target: string) => string | undefined,
): string {
  return content.replace(ANY_LINK_RE, (whole, bang: string, inner: string) => {
    const target = parseLinkTarget(inner);
    const old = target && before(target);
    if (!old) return whole;
    const now = moves.get(old) ?? old;
    if (after(target) === now) return whole;
    const title = titleOf(now);
    const next = !target.includes('/') && after(title) === now ? title : stemOf(now);
    const rest = /[#|].*$/.exec(inner)?.[0] ?? '';
    return `${bang}[[${next}${rest}]]`;
  });
}
