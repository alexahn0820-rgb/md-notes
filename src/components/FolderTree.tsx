import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import type { Note } from '../types';
import type { FolderNode } from '../lib/folders';
import { FIXED_FOLDERS, canMoveFolder, toFolderPath } from '../lib/folders';
import { folderOf, nfc, titleOf } from '../lib/paths';
import { Icon } from './Icon';

/** 노트·폴더 끌기에만 쓰는 형식 (편집기에 글자로 떨어지지 않게) */
const DRAG_TYPE = 'application/x-md-note';
/** 폴더 하나에서 한 번에 그리는 노트 수 */
const PAGE = 200;

export function FolderTree({
  root,
  open,
  onToggle,
  activePath,
  pinned,
  canDrag,
  canDrop,
  onOpen,
  onNew,
  onFolderMenu,
  onNoteMenu,
  onMove,
  onMoveFolder,
}: {
  root: FolderNode<Note>;
  /** 펼친 폴더 */
  open: Set<string>;
  onToggle: (folder: string) => void;
  activePath?: string;
  pinned: (path: string) => boolean;
  canDrag: boolean;
  canDrop: (folder: string) => boolean;
  onOpen: (path: string) => void;
  onNew: (folder: string) => void;
  onFolderMenu: (folder: string) => void;
  onNoteMenu: (path: string) => void;
  onMove: (path: string, folder: string) => void;
  onMoveFolder: (folder: string, parent: string) => void;
}) {
  const dragging = useRef<{ path: string; isFolder: boolean } | null>(null);
  /** 놓으면 들어갈 폴더 ('' = 맨 위) */
  const [drop, setDrop] = useState<string | null>(null);
  const [limits, setLimits] = useState<Record<string, number>>({});

  const targetOf = (e: DragEvent): string | null => {
    const from = dragging.current;
    if (!from) return null;
    const dir = (e.target as Element).closest<HTMLElement>('[data-dir]')?.dataset.dir ?? '';
    const ok = from.isFolder ? canMoveFolder(from.path, dir) : dir !== folderOf(from.path) && canDrop(dir);
    return ok ? dir : null;
  };
  const dragProps = (path: string, isFolder: boolean) => ({
    draggable: canDrag && !(isFolder && (FIXED_FOLDERS.has(path) || path.startsWith('wiki/'))),
    onDragStart: (e: DragEvent) => {
      dragging.current = { path, isFolder };
      e.dataTransfer.setData(DRAG_TYPE, path);
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragEnd: () => {
      dragging.current = null;
      setDrop(null);
    },
  });
  const menu = (e: MouseEvent, run: () => void) => {
    e.preventDefault();
    run();
  };

  const renderNode = (node: FolderNode<Note>, depth: number): ReactNode => {
    const limit = limits[node.path] ?? PAGE;
    const pad = { paddingLeft: 8 + depth * 16 };
    return (
      <>
        {node.folders.map((f) => {
          const isOpen = open.has(f.path);
          return (
            <li key={'d:' + f.path}>
              <div className={`tree-row ${drop === f.path ? 'drop' : ''}`} data-dir={f.path} {...dragProps(f.path, true)} onContextMenu={(e) => menu(e, () => onFolderMenu(f.path))}>
                <button className="tree-main" style={pad} aria-expanded={isOpen} onClick={() => onToggle(f.path)}>
                  <span className={`tree-arrow ${isOpen ? 'open' : ''}`}><Icon name="chevron" size={16} /></span>
                  <Icon name="folder" size={17} />
                  <span className="tree-name">{f.name}</span>
                  <span className="tree-count">{f.count || ''}</span>
                </button>
                {f.path.split('/')[0] !== 'wiki' && (
                  <button className="tree-act" onClick={() => onNew(f.path)} aria-label={`${f.name}에 새 노트`} title="여기에 새 노트">
                    <Icon name="plus" size={17} />
                  </button>
                )}
                <button className="tree-act" onClick={() => onFolderMenu(f.path)} aria-label={`${f.name} 폴더 메뉴`} title="폴더 메뉴">
                  <Icon name="more" size={17} />
                </button>
              </div>
              {isOpen && <ul>{renderNode(f, depth + 1)}</ul>}
            </li>
          );
        })}
        {node.notes.slice(0, limit).map((n) => (
          <li key={n.path}>
            <div
              className={`tree-row ${n.path === activePath ? 'active' : ''}`}
              data-dir={node.path}
              {...dragProps(n.path, false)}
              onContextMenu={(e) => menu(e, () => onNoteMenu(n.path))}
            >
              <button className="tree-main note" style={pad} onClick={() => onOpen(n.path)}>
                <span className="tree-name">{pinned(n.path) && '📌 '}{titleOf(n.path)}</span>
              </button>
              <button className="tree-act" onClick={() => onNoteMenu(n.path)} aria-label={`${titleOf(n.path)} 메뉴`} title="노트 메뉴">
                <Icon name="more" size={17} />
              </button>
            </div>
          </li>
        ))}
        {node.notes.length > limit && (
          <li>
            <button className="tree-main tree-more" style={pad} onClick={() => setLimits({ ...limits, [node.path]: limit + PAGE })}>
              {node.notes.length - limit}개 더 보기
            </button>
          </li>
        )}
        {node.path && !node.notes.length && !node.folders.length && (
          <li className="tree-empty" style={pad}>비어 있음 · 노트를 넣기 전에는 이 기기에만 보입니다</li>
        )}
      </>
    );
  };

  return (
    <ul
      className={`note-list tree ${drop === '' ? 'drop-root' : ''}`}
      onDragOver={(e) => {
        const t = targetOf(e);
        setDrop(t);
        if (t !== null) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(e) => {
        const t = targetOf(e);
        const from = dragging.current;
        dragging.current = null;
        setDrop(null);
        if (t === null || !from) return;
        e.preventDefault();
        if (from.isFolder) onMoveFolder(from.path, t);
        else onMove(from.path, t);
      }}
    >
      {renderNode(root, 0)}
      {!root.count && !root.folders.length && <li className="empty">아직 노트가 없습니다.</li>}
    </ul>
  );
}

export interface MenuAction {
  label: string;
  danger?: boolean;
  run: () => void;
}

/** 아래에서 올라오는 메뉴 (폴더·노트) */
export function ActionSheet({ title, note, actions, onClose }: { title: string; note?: string; actions: MenuAction[]; onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <strong>{title}</strong>
          <button className="icon-btn text" onClick={onClose}>닫기</button>
        </div>
        <ul className="pick-list">
          {actions.map((a) => (
            <li key={a.label}>
              <button
                className={a.danger ? 'err' : ''}
                onClick={() => {
                  onClose();
                  a.run();
                }}
              >
                {a.label}
              </button>
            </li>
          ))}
        </ul>
        {note && <p className="muted small sheet-foot">{note}</p>}
      </div>
    </div>
  );
}

/** 노트나 폴더를 옮길 폴더 고르기. 없는 이름을 쓰면 새 폴더로 옮긴다 */
export function FolderPicker({ path, isFolder, folders, onPick, onClose }: { path: string; isFolder?: boolean; folders: string[]; onPick: (folder: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEscape(onClose);
  const from = folderOf(path);
  const items = useMemo(() => {
    const t = nfc(q).trim().toLowerCase();
    const allowed = (f: string) => (isFolder ? canMoveFolder(path, f) : f !== from);
    const list = folders.filter((f) => allowed(f) && f.toLowerCase().includes(t)).map((f) => ({ folder: f, label: f }));
    if (!t && allowed('')) list.unshift({ folder: '', label: '맨 위 (폴더 없음)' });
    const made = t ? toFolderPath(q) : null;
    if (made && made.split('/')[0] !== 'wiki' && allowed(made) && !folders.includes(made)) list.push({ folder: made, label: `+ 새 폴더 "${made}"` });
    return list;
  }, [q, folders, from, isFolder, path]);
  const choose = (i: number) => {
    const it = items[i];
    if (!it) return;
    onClose();
    onPick(it.folder);
  };
  return (
    <div className="modal top" onClick={onClose}>
      <div className="sheet switcher" role="dialog" aria-label="폴더로 이동" onClick={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          placeholder={`"${titleOf(path)}"을(를) 옮길 폴더 · 없으면 새로 만들기`}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(sel);
            }
          }}
        />
        <ul>
          {items.map((it, i) => (
            <li key={it.label}>
              <button className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}>{it.label}</button>
            </li>
          ))}
          {!items.length && <li className="tree-empty">옮길 수 있는 다른 폴더가 없습니다. 새 폴더 이름을 입력하세요.</li>}
        </ul>
      </div>
    </div>
  );
}

function useEscape(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && ref.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
