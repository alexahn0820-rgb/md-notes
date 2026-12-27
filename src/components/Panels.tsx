import { useEffect, useMemo, useRef, useState } from 'react';
import type { Note, TrashItem } from '../types';
import type { NoteCard } from '../lib/cards';
import { splitFrontmatter } from '../lib/frontmatter';
import { folderOf, nfc, stemOf, titleOf } from '../lib/paths';
import { previewLine, toChosung } from '../lib/search';
import { extractTasks, taskLabel, type Task } from '../lib/tasks';
import { tagCounts } from '../lib/tags';
import type { Template } from '../lib/templates';
import type { InboxSuggestion } from '../sync/extras';
import { Icon } from './Icon';
import { TYPE_PRESETS } from '../lib/props';

function PanelHead({ title, onBack, right }: { title: string; onBack: () => void; right?: React.ReactNode }) {
  return (
    <header className="bar">
      <button className="icon-btn" onClick={onBack} aria-label="뒤로">
        <Icon name="back" size={26} />
      </button>
      <h1 className="bar-title">{title}</h1>
      {right}
    </header>
  );
}

// ---------------------------------------------------------------- 인박스 정리

export interface TriageInput {
  title: string;
  folder: string;
  type: string;
  tags: string[];
  /** 끝에 "관련: [[…]]"로 걸 노트 */
  links?: string[];
}

export interface InboxAiState {
  enabled: boolean;
  waiting: boolean;
  /** 요청한 지 오래됐는데 답이 없음 */
  late: boolean;
  offline: boolean;
  /** 지난 작업의 실패 이유: token(토큰 없음), failed */
  error: string;
  /** 한 번에 다 못 해서 남은 메모 수 */
  remaining: number;
  onRequest: () => void;
}

export function InboxView({
  notes,
  folders,
  onTriage,
  onOpen,
  onDelete,
  onBack,
  suggestions,
  excluded,
  ai,
}: {
  suggestions: Map<string, InboxSuggestion>;
  excluded: (path: string) => boolean;
  ai: InboxAiState;
  notes: Note[];
  folders: string[];
  onTriage: (path: string, input: TriageInput) => Promise<void>;
  onOpen: (path: string) => void;
  onDelete: (path: string) => void;
  onBack: () => void;
}) {
  const inbox = notes.filter((n) => n.path.startsWith('inbox/')).sort((a, b) => a.path.localeCompare(b.path));
  return (
    <div className="panel side-panel">
      <PanelHead title={`인박스 정리 (${inbox.length})`} onBack={onBack} />
      <div className="side-body">
        <p className="muted small">
          빠른 메모에 제목·폴더·종류·태그를 정해 옮깁니다. 이 노트를 가리키는 링크도 함께 고쳐집니다.
        </p>
        <InboxAiBar ai={ai} todo={inbox.filter((n) => !suggestions.has(n.path) && !excluded(n.path) && splitFrontmatter(n.content).body.trim()).length} />
        <datalist id="dl-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
        {inbox.map((n) => (
          <TriageRow key={n.path} note={n} suggestion={suggestions.get(n.path)} newFolder={(f) => !!f && !folders.includes(f)} onTriage={onTriage} onOpen={onOpen} onDelete={onDelete} />
        ))}
        {!inbox.length && <p className="empty">인박스가 비었습니다.</p>}
      </div>
    </div>
  );
}

/** 인박스 위의 AI 제안 요청 줄 */
function InboxAiBar({ ai, todo }: { ai: InboxAiState; todo: number }) {
  if (!ai.enabled) return <p className="muted small">GitHub 동기화를 켜면 AI에게 정리 제안을 받을 수 있습니다.</p>;
  const busy = ai.waiting && !ai.late;
  return (
    <div className="ai-bar">
      <button className="btn" disabled={busy || !todo} onClick={ai.onRequest}>
        {busy ? 'AI 제안 기다리는 중…' : todo ? `AI 제안 받기 (${todo})` : 'AI 제안 받기'}
      </button>
      <span className={`small ${!ai.waiting && ai.error && todo ? 'err' : 'muted'}`}>
        {ai.waiting && ai.offline
          ? '연결되면 요청을 보냅니다.'
          : ai.late
            ? '15분이 지나도 답이 없습니다. 노트 저장소의 GitHub Actions에서 "인박스 제안"을 확인하세요.'
            : ai.waiting
              ? '몇 분 걸립니다. 다른 일을 해도 됩니다.'
              : ai.error === 'token' && todo
                ? '노트 저장소의 Secrets에 CLAUDE_CODE_OAUTH_TOKEN이 없어 제안을 만들지 못했습니다.'
                : ai.error && todo
                  ? '제안을 만들지 못했습니다. 노트 저장소의 GitHub Actions에서 이유를 확인하세요.'
                  : ai.remaining && todo
                    ? '메모가 많아 일부만 제안했습니다. 다시 누르면 이어서 합니다.'
                    : todo
                      ? '메모를 Claude가 읽고 제목·폴더·태그를 제안합니다.'
                      : '새로 제안할 메모가 없습니다.'}
      </span>
    </div>
  );
}

function TriageRow({
  suggestion: ai,
  newFolder,
  note,
  onTriage,
  onOpen,
  onDelete,
}: {
  suggestion?: InboxSuggestion;
  newFolder: (folder: string) => boolean;
  note: Note;
  onTriage: (path: string, input: TriageInput) => Promise<void>;
  onOpen: (path: string) => void;
  onDelete: (path: string) => void;
}) {
  const body = splitFrontmatter(note.content).body.trim();
  const [title, setTitle] = useState(() => previewLine(note.content).replace(/[\\:*?"<>|#^[\]/]/g, ' ').trim().slice(0, 40) || titleOf(note.path));
  const [folder, setFolder] = useState('');
  const [type, setType] = useState(splitFrontmatter(note.content).meta.type ?? '');
  const [tags, setTags] = useState('');
  const [links, setLinks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = (input: TriageInput) => {
    setBusy(true);
    void onTriage(note.path, input).finally(() => setBusy(false));
  };
  return (
    <div className="triage">
      <button className="triage-body" onClick={() => onOpen(note.path)}>
        <span className="muted small">{titleOf(note.path)}</span>
        <span>{body ? body.split('\n').slice(0, 3).join(' ').slice(0, 160) : '(빈 메모)'}</span>
      </button>
      {ai && (
        <div className="suggest">
          <div><span className="ai-mark">AI 제안</span> <strong>{ai.title}</strong></div>
          <div className="small">
            {ai.folder ? `${ai.folder}${newFolder(ai.folder) ? ' (새 폴더)' : ''}` : '맨 위 (폴더 없음)'}
            {ai.type && ` · ${ai.type}`}
            {ai.tags.length > 0 && ` · ${ai.tags.map((t) => '#' + t).join(' ')}`}
          </div>
          {ai.links.length > 0 && <div className="small">연결: {ai.links.map((l) => `[[${l}]]`).join(' ')}</div>}
          {ai.reason && <div className="muted small">{ai.reason}</div>}
          <div className="row">
            <button
              className="btn primary small-btn"
              disabled={busy}
              onClick={() => run({ title: ai.title, folder: ai.folder, type: type || ai.type || '', tags: ai.tags, links: ai.links })}
            >
              이대로 적용
            </button>
            <button
              className="btn small-btn"
              onClick={() => {
                setTitle(ai.title);
                setFolder(ai.folder);
                setType(type || ai.type || '');
                setTags(ai.tags.join(', '));
                setLinks(ai.links);
              }}
            >
              고쳐서 쓰기
            </button>
          </div>
        </div>
      )}
      <div className="triage-fields">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="제목" />
        <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="폴더 (비우면 맨 위)" list="dl-folders" />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">종류</option>
          {[...new Set([...TYPE_PRESETS, type])].filter(Boolean).map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="태그, 쉼표로" />
      </div>
      {links.length > 0 && (
        <div className="chips triage-links">
          {links.map((l) => (
            <button key={l} className="chip" onClick={() => setLinks(links.filter((x) => x !== l))} aria-label={`${l} 연결 빼기`}>[[{l}]] ×</button>
          ))}
        </div>
      )}
      <div className="row">
        <button
          className="btn primary"
          disabled={busy || !title.trim()}
          onClick={() => {
            run({
              title: title.trim(),
              folder: folder.trim().replace(/^\/+|\/+$/g, ''),
              type,
              tags: tags.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean),
              links,
            });
          }}
        >
          정리
        </button>
        <button className="btn" onClick={() => onDelete(note.path)}>삭제</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 할 일 모아 보기

export function TasksView({
  notes,
  onToggle,
  onOpen,
  onBack,
}: {
  notes: Note[];
  onToggle: (path: string, line: number) => void;
  onOpen: (path: string, line: number) => void;
  onBack: () => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const all = useMemo(
    () => notes.flatMap((n) => extractTasks(n.content).map((t) => ({ ...t, path: n.path }))),
    [notes],
  );
  const shown = all.filter((t) => showDone || !t.done);
  const groups: [string, (Task & { path: string })[]][] = [
    ['기한 지남', shown.filter((t) => !t.done && t.due && t.due < today)],
    ['오늘', shown.filter((t) => !t.done && t.due === today)],
    ['예정', shown.filter((t) => !t.done && t.due && t.due > today).sort((a, b) => a.due!.localeCompare(b.due!))],
    ['날짜 없음', shown.filter((t) => !t.done && !t.due)],
    ['완료', shown.filter((t) => t.done)],
  ];
  return (
    <div className="panel side-panel">
      <PanelHead
        title={`할 일 (${all.filter((t) => !t.done).length})`}
        onBack={onBack}
        right={
          <button className={`icon-btn text ${showDone ? 'on' : ''}`} onClick={() => setShowDone(!showDone)}>
            완료 {showDone ? '숨기기' : '보기'}
          </button>
        }
      />
      <div className="side-body">
        <p className="muted small">노트의 "- [ ] 할 일"을 모아 봅니다. 기한은 "📅 2026-12-29" 또는 "due:2026-12-29"로 씁니다.</p>
        {groups.map(([name, list]) =>
          list.length ? (
            <section key={name} className="task-group">
              <h2 className={name === '기한 지남' ? 'err' : ''}>{name} {list.length}</h2>
              <ul>
                {list.map((t) => (
                  <li key={t.path + t.line} className={t.done ? 'done' : ''}>
                    <input type="checkbox" checked={t.done} onChange={() => onToggle(t.path, t.line)} />
                    <button onClick={() => onOpen(t.path, t.line)}>
                      <span>{taskLabel(t.text) || '(내용 없음)'}</span>
                      <span className="muted small">
                        {stemOf(t.path)}
                        {t.due && ` · ${t.due}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null,
        )}
        {!shown.length && <p className="empty">할 일이 없습니다.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 태그 관리

export function TagsView({
  cards,
  onSearch,
  onRename,
  onBack,
}: {
  cards: Map<string, NoteCard>;
  onSearch: (tag: string) => void;
  onRename: (from: string, to: string) => Promise<number>;
  onBack: () => void;
}) {
  const tags = useMemo(() => tagCounts(cards.values()), [cards]);
  return (
    <div className="panel side-panel">
      <PanelHead title={`태그 (${tags.length})`} onBack={onBack} />
      <div className="side-body">
        <p className="muted small">태그를 누르면 그 태그의 노트를 찾습니다. 이름을 바꾸면 모든 노트에 반영되고, 이미 있는 이름으로 바꾸면 합쳐집니다.</p>
        <ul className="tag-list">
          {tags.map(({ tag, count }) => (
            <li key={tag}>
              <button className="tag-name" onClick={() => onSearch(tag)}>
                #{tag} <span className="muted">{count}</span>
              </button>
              <button
                className="btn small-btn"
                onClick={() => {
                  const to = prompt(`"#${tag}"의 새 이름 (이미 있는 태그면 합쳐집니다)`, tag)?.trim().replace(/^#/, '');
                  if (to && to !== tag) void onRename(tag, to);
                }}
              >
                이름 바꾸기
              </button>
            </li>
          ))}
        </ul>
        {!tags.length && <p className="empty">아직 태그가 없습니다. 본문에 #태그를 쓰거나 노트 정보(ⓘ)에서 추가하세요.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 휴지통

export function TrashView({
  items,
  onRestore,
  onPurge,
  onEmpty,
  onBack,
}: {
  items: TrashItem[];
  onRestore: (item: TrashItem) => void;
  onPurge: (item: TrashItem) => void;
  onEmpty: () => void;
  onBack: () => void;
}) {
  return (
    <div className="panel side-panel">
      <PanelHead
        title={`휴지통 (${items.length})`}
        onBack={onBack}
        right={
          items.length > 0 && (
            <button className="icon-btn text" onClick={() => confirm('휴지통을 비울까요? 되돌릴 수 없습니다.') && onEmpty()}>
              비우기
            </button>
          )
        }
      />
      <div className="side-body">
        <p className="muted small">지운 노트는 이 기기에 30일 동안 보관됩니다. GitHub에 올라갔던 노트는 노트 정보의 "이전 버전"에서도 되살릴 수 있습니다.</p>
        <ul className="trash-list">
          {items.map((it) => (
            <li key={it.path + it.deletedAt}>
              <div>
                <strong>{stemOf(it.path)}</strong>
                <div className="muted small">
                  {new Date(it.deletedAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} 삭제 · {previewLine(it.content) || '내용 없음'}
                </div>
              </div>
              <div className="row">
                <button className="btn" onClick={() => onRestore(it)}>되살리기</button>
                <button className="btn danger" onClick={() => onPurge(it)}>영구 삭제</button>
              </div>
            </li>
          ))}
        </ul>
        {!items.length && <p className="empty">휴지통이 비었습니다.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 빠른 열기 (Ctrl+K)

export function QuickSwitcher({
  cards,
  onOpen,
  onCreate,
  onClose,
}: {
  cards: Map<string, NoteCard>;
  onOpen: (path: string) => void;
  onCreate: (title: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const results = useMemo(() => {
    const t = nfc(q).trim().toLowerCase();
    const all = [...cards.values()];
    if (!t) return all.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
    const cho = /^[ㄱ-ㅎ]+$/.test(t);
    const scored: { c: NoteCard; s: number }[] = [];
    for (const c of all) {
      const title = c.title.toLowerCase();
      const names = [title, stemOf(c.path).toLowerCase(), ...c.aliases.map((a) => a.toLowerCase())];
      let s = 0;
      if (names.some((n) => n === t)) s = 4;
      else if (names.some((n) => n.startsWith(t))) s = 3;
      else if (names.some((n) => n.includes(t))) s = 2;
      else if (cho && toChosung(c.title).includes(t)) s = 1;
      if (s) scored.push({ c, s });
    }
    return scored.sort((a, b) => b.s - a.s || b.c.updatedAt - a.c.updatedAt).slice(0, 30).map((x) => x.c);
  }, [q, cards]);
  useEffect(() => setSel(0), [q]);

  const choose = (i: number) => {
    const c = results[i];
    if (c) onOpen(c.path);
    else if (q.trim()) onCreate(q.trim());
    onClose();
  };

  return (
    <div className="modal top" onClick={onClose}>
      <div className="sheet switcher" onClick={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          placeholder="노트 이름 (초성 가능) · Enter 열기 · 없으면 새로 만들기"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(sel);
            } else if (e.key === 'Escape') onClose();
          }}
        />
        <ul>
          {results.map((c, i) => (
            <li key={c.path}>
              <button className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}>
                <span>{c.title}</span>
                <span className="muted small">{folderOf(c.path)}</span>
              </button>
            </li>
          ))}
          {!results.length && q.trim() && (
            <li>
              <button className="sel" onClick={() => choose(-1)}>
                + "{q.trim()}" 새 노트 만들기
              </button>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 템플릿 고르기

export function TemplatePicker({
  templates,
  mode,
  onPick,
  onClose,
}: {
  templates: Template[];
  mode: 'new' | 'insert';
  onPick: (tpl: Template | null) => void;
  onClose: () => void;
}) {
  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <strong>{mode === 'new' ? '새 노트' : '템플릿 넣기'}</strong>
          <button className="icon-btn text" onClick={onClose}>닫기</button>
        </div>
        <ul className="pick-list">
          {mode === 'new' && (
            <li>
              <button onClick={() => onPick(null)}>
                <strong>빈 노트</strong>
              </button>
            </li>
          )}
          {templates.map((t) => (
            <li key={t.path ?? t.name}>
              <button onClick={() => onPick(t)}>
                <strong>{t.name}</strong>
                <span className="muted small">{t.path ? '내 템플릿' : '기본'}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="muted small sheet-foot">templates/ 폴더에 노트를 만들면 내 템플릿이 됩니다. {'{{date}} {{time}} {{title}} {{weekday}}'}를 쓸 수 있습니다.</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 위키 (AI가 만든 주제 문서)

export function WikiView({
  pages,
  onOpen,
  onGraph,
  onBack,
}: {
  pages: { path: string; title: string; summary: string; notes: number }[];
  onOpen: (path: string) => void;
  onGraph?: () => void;
  onBack: () => void;
}) {
  const [q, setQ] = useState('');
  const index = pages.find((p) => p.path === 'wiki/위키 목차.md');
  const list = pages
    .filter((p) => p !== index)
    .filter((p) => !q.trim() || p.title.toLowerCase().includes(q.trim().toLowerCase()) || toChosung(p.title).includes(q.trim()))
    .sort((a, b) => b.notes - a.notes || a.title.localeCompare(b.title, 'ko'));
  return (
    <div className="panel side-panel">
      <PanelHead
        title={`위키 (${pages.length - (index ? 1 : 0)})`}
        onBack={onBack}
        right={onGraph && <button className="icon-btn text" onClick={onGraph}>그래프</button>}
      />
      <div className="side-body">
        <p className="muted small">
          여러 노트에 걸친 주제(프로젝트·사람·회사·태그)를 AI가 노트를 근거로 정리한 문서입니다. 매일 새벽 노트 저장소에서 다시 만들어지므로, 고친 내용은 다음 정리 때 덮어써집니다.
        </p>
        {pages.length === 0 ? (
          <p className="empty">아직 위키가 없습니다. 같은 사람·주제가 두 개 이상의 노트에 나오면 노트 저장소의 AI 정리 작업이 만듭니다.</p>
        ) : (
          <>
            {index && (
              <button className="btn" onClick={() => onOpen(index.path)}>
                위키 목차 보기
              </button>
            )}
            <input className="side-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="주제 찾기" />
            <ul className="wiki-list">
              {list.map((p) => (
                <li key={p.path}>
                  <button onClick={() => onOpen(p.path)}>
                    <strong>{p.title}</strong>
                    <span className="muted small"> · 노트 {p.notes}개</span>
                    <div className="muted small">{p.summary}</div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
