import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GitHubSettings, Note, SyncBase } from './types';
import { IndexedDBStorage } from './storage/IndexedDBStorage';
import { SyncEngine } from './sync/SyncEngine';
import { GitHubRemote } from './sync/GitHubRemote';
import { Editor, type EditorHandle, type LinkOption } from './components/Editor';
import { Preview } from './components/Preview';
import { Settings } from './components/Settings';
import { Icon } from './components/Icon';
import { resolveLink } from './lib/links';
import { buildNoteCards, type NoteCard } from './lib/cards';
import { GraphView } from './components/GraphView';
import { folderOf, quickMemoPath, stemOf, titleOf, toNotePath, uniquePath } from './lib/paths';
import { displayDate, splitFrontmatter, withCreated } from './lib/frontmatter';
import { previewLine, searchNotes } from './lib/search';
import { exportZip } from './lib/exportZip';
import { planZipImport } from './lib/importZip';

const storage = new IndexedDBStorage();
const SAVE_DELAY = 500;
const SYNC_AFTER_EDIT = 5000;

type View = 'list' | 'note' | 'graph' | 'settings';
type SyncState = 'idle' | 'syncing' | 'done' | 'error' | 'offline';
interface NavState {
  view: View;
  path?: string;
}

function formatTime(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}

export default function App() {
  const [allNotes, setAllNotes] = useState<Note[]>([]);
  const [bases, setBases] = useState<Map<string, SyncBase>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [nav, setNav] = useState<NavState>({ view: 'list' });
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [settings, setSettings] = useState<GitHubSettings | null>(null);
  const [sync, setSync] = useState<{ state: SyncState; message?: string; at?: number }>({ state: 'idle' });
  const [justCreated, setJustCreated] = useState<string | null>(null);
  /** 열자마자 본문에 커서를 둘 노트 (빠른 메모) */
  const [focusBody, setFocusBody] = useState<string | null>(null);
  /** 노트 아래 카드 패널 펼침 */
  const [infoOpen, setInfoOpen] = useState(false);
  /** 아무것도 쓰지 않고 나가면 지울 빠른 메모 */
  const quickMemos = useRef(new Set<string>());
  const [toast, setToast] = useState<string | null>(null);

  const pending = useRef(new Map<string, { note: Note; timer: number }>());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const editorRef = useRef<EditorHandle>(null);

  // ---------- 저장소 ----------
  const reload = useCallback(async () => {
    const [ns, bs] = await Promise.all([storage.listNotes(true), storage.listBases()]);
    const map = new Map(ns.map((n) => [n.path, n]));
    // 아직 저장 대기 중인 편집 내용이 우선
    for (const { note } of pending.current.values()) map.set(note.path, note);
    setAllNotes([...map.values()]);
    setBases(new Map(bs.map((b) => [b.path, b])));
  }, []);

  const flushOne = useCallback(async (path: string) => {
    const p = pending.current.get(path);
    if (!p) return;
    clearTimeout(p.timer);
    pending.current.delete(path);
    await storage.putNote(p.note);
  }, []);

  const flushAll = useCallback(async () => {
    await Promise.all([...pending.current.keys()].map(flushOne));
  }, [flushOne]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast((t) => (t === text ? null : t)), 3500);
  }, []);

  // ---------- 동기화 ----------
  const syncing = useRef(false);
  const again = useRef(false);
  const syncTimer = useRef<number | undefined>(undefined);

  const runSync = useCallback(async () => {
    clearTimeout(syncTimer.current);
    const cfg = settingsRef.current;
    if (!cfg) return;
    if (syncing.current) {
      again.current = true;
      return;
    }
    if (!navigator.onLine) {
      setSync((s) => ({ ...s, state: 'offline' }));
      return;
    }
    syncing.current = true;
    setSync((s) => ({ ...s, state: 'syncing' }));
    try {
      await flushAll();
      const engine = new SyncEngine(storage, new GitHubRemote(cfg), {
        shouldSkip: (p) => pending.current.has(p),
      });
      const r = await engine.sync();
      await reload();
      if (r.conflicts.length) showToast(`충돌 사본 ${r.conflicts.length}개를 만들었습니다`);
      if (r.errors.length) {
        setSync({ state: 'error', message: r.errors.map((e) => `${e.path}: ${e.message}`).join('\n'), at: Date.now() });
      } else {
        setSync({ state: 'done', at: Date.now() });
      }
    } catch (e) {
      setSync({ state: navigator.onLine ? 'error' : 'offline', message: e instanceof Error ? e.message : String(e) });
    } finally {
      syncing.current = false;
      if (again.current) {
        again.current = false;
        void runSync();
      }
    }
  }, [flushAll, reload, showToast]);

  const scheduleSync = useCallback(
    (ms: number) => {
      clearTimeout(syncTimer.current);
      syncTimer.current = window.setTimeout(() => void runSync(), ms);
    },
    [runSync],
  );

  // ---------- 시작 ----------
  useEffect(() => {
    void (async () => {
      setSettings((await storage.getSetting<GitHubSettings>('github')) ?? null);
      await reload();
      setLoaded(true);
      void navigator.storage?.persist?.();
    })();
    history.replaceState({ view: 'list' } satisfies NavState, '');
  }, [reload]);

  // 설정을 불러오거나 바꾸면 동기화
  useEffect(() => {
    if (loaded && settings) void runSync();
  }, [loaded, settings, runSync]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') void runSync();
      else void flushAll();
    };
    const onOnline = () => void runSync();
    const onOffline = () => setSync((s) => ({ ...s, state: 'offline' }));
    const onHide = () => void flushAll();
    const onPop = (e: PopStateEvent) => setNav((e.state as NavState) ?? { view: 'list' });
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('popstate', onPop);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('popstate', onPop);
    };
  }, [runSync, flushAll]);

  // ---------- 파생 데이터 ----------
  const notes = useMemo(
    () => allNotes.filter((n) => !n.deleted).sort((a, b) => b.updatedAt - a.updatedAt),
    [allNotes],
  );
  const paths = useMemo(() => notes.map((n) => n.path), [notes]);
  const current = nav.view === 'note' && nav.path ? notes.find((n) => n.path === nav.path) : undefined;

  const unsynced = useMemo(
    () =>
      allNotes.filter((n) => {
        const b = bases.get(n.path);
        return n.deleted ? !!b : !b || b.content !== n.content;
      }).length,
    [allNotes, bases],
  );

  const cards = useMemo(() => buildNoteCards(notes), [notes]);
  const card = current ? cards.get(current.path) : undefined;
  const results = useMemo(
    () => (query.trim() ? searchNotes(notes, query, (n) => cards.get(n.path)?.tags ?? []) : null),
    [notes, query, cards],
  );
  const linkExists = useCallback((t: string) => !!resolveLink(t, paths), [paths]);

  const linkOptions = useCallback((): LinkOption[] => {
    const count = new Map<string, number>();
    for (const p of paths) count.set(titleOf(p), (count.get(titleOf(p)) ?? 0) + 1);
    return paths
      .filter((p) => p !== current?.path)
      .map((p) => ({
        label: (count.get(titleOf(p)) ?? 0) > 1 ? stemOf(p) : titleOf(p),
        detail: folderOf(p) || undefined,
      }));
  }, [paths, current?.path]);

  // 열려 있던 노트가 다른 기기에서 삭제되면 목록으로
  useEffect(() => {
    if (loaded && nav.view === 'note' && nav.path && !current && !pending.current.has(nav.path)) {
      setNav({ view: 'list' });
      history.replaceState({ view: 'list' }, '');
    }
  }, [loaded, nav, current]);

  // ---------- 동작 ----------
  const go = useCallback((next: NavState) => {
    history.pushState(next, '');
    setNav(next);
  }, []);

  const back = useCallback(() => {
    if (history.state && (history.state as NavState).view !== 'list') history.back();
    else setNav({ view: 'list' });
  }, []);

  const openNote = useCallback(
    async (path: string, opts?: { replace?: boolean }) => {
      await flushAll();
      const next = { view: 'note' as const, path };
      if (opts?.replace) {
        history.replaceState(next, '');
        setNav(next);
      } else go(next);
    },
    [flushAll, go],
  );

  const updateContent = useCallback(
    (path: string, content: string) => {
      const note: Note = { path, content, updatedAt: Date.now() };
      setAllNotes((prev) => prev.map((n) => (n.path === path ? note : n)));
      const old = pending.current.get(path);
      if (old) clearTimeout(old.timer);
      const timer = window.setTimeout(() => void flushOne(path), SAVE_DELAY);
      pending.current.set(path, { note, timer });
      if (settingsRef.current) scheduleSync(SYNC_AFTER_EDIT);
    },
    [flushOne, scheduleSync],
  );

  const createNote = useCallback(
    async (desired?: string, initial = '') => {
      const base = (desired && toNotePath(desired)) || '제목 없음.md';
      // 삭제 표시만 남은 경로는 새 노트로 덮어써도 된다 (다음 동기화 때 수정으로 처리됨)
      const path = uniquePath(base, (p) => notes.some((n) => n.path === p));
      const now = new Date();
      const note: Note = { path, content: withCreated(initial, now), updatedAt: now.getTime() };
      await storage.putNote(note);
      await reload();
      setMode('edit');
      setJustCreated(desired ? null : path);
      await openNote(path);
      return path;
    },
    [notes, reload, openNote],
  );

  /** 제목을 묻지 않고 inbox/날짜 시각.md 를 만들어 바로 쓰기 시작한다 */
  const quickMemo = useCallback(async () => {
    const now = new Date();
    const path = quickMemoPath(now, (p) => notes.some((n) => n.path === p));
    await storage.putNote({ path, content: withCreated('', now), updatedAt: now.getTime() });
    quickMemos.current.add(path);
    await reload();
    setMode('edit');
    setJustCreated(null);
    setFocusBody(path);
    await openNote(path);
  }, [notes, reload, openNote]);

  // 빠른 메모를 열었다가 아무것도 쓰지 않고 나가면 빈 메모를 남기지 않는다
  const openPath = nav.view === 'note' ? nav.path : undefined;
  useEffect(() => {
    for (const path of [...quickMemos.current]) {
      if (path === openPath) continue;
      quickMemos.current.delete(path);
      void (async () => {
        await flushOne(path);
        const n = await storage.getNote(path);
        if (n && !n.deleted && !splitFrontmatter(n.content).body.trim() && !bases.has(path)) {
          await storage.removeNote(path);
          await reload();
        }
      })();
    }
  }, [openPath, flushOne, bases, reload]);

  // 앱 아이콘 바로가기(./?memo=1)로 열면 빠른 메모부터
  const memoFromUrl = useRef(new URLSearchParams(location.search).has('memo'));
  useEffect(() => {
    if (!loaded || !memoFromUrl.current) return;
    memoFromUrl.current = false;
    history.replaceState(history.state, '', location.pathname);
    void quickMemo();
  }, [loaded, quickMemo]);

  const deleteNote = useCallback(
    async (note: Note) => {
      if (!confirm(`"${titleOf(note.path)}" 노트를 삭제할까요?`)) return;
      const p = pending.current.get(note.path);
      if (p) {
        clearTimeout(p.timer);
        pending.current.delete(note.path);
      }
      if (bases.has(note.path)) await storage.putNote({ ...note, deleted: true, updatedAt: Date.now() });
      else await storage.removeNote(note.path);
      await reload();
      back();
      if (settingsRef.current) scheduleSync(1000);
    },
    [bases, reload, back, scheduleSync],
  );

  const renameNote = useCallback(
    async (note: Note, input: string) => {
      const next = toNotePath(input);
      if (!next || next === note.path) return false;
      if (notes.some((n) => n.path === next)) {
        showToast('같은 이름의 노트가 이미 있습니다');
        return false;
      }
      await flushOne(note.path);
      const latest = (await storage.getNote(note.path)) ?? note;
      await storage.putNote({ path: next, content: latest.content, updatedAt: Date.now() });
      if (bases.has(note.path)) await storage.putNote({ ...latest, deleted: true, updatedAt: Date.now() });
      else await storage.removeNote(note.path);
      await reload();
      history.replaceState({ view: 'note', path: next }, '');
      setNav({ view: 'note', path: next });
      if (settingsRef.current) scheduleSync(1000);
      return true;
    },
    [notes, bases, flushOne, reload, showToast, scheduleSync],
  );

  const followLink = useCallback(
    async (target: string) => {
      const found = resolveLink(target, paths);
      if (found) {
        await openNote(found);
      } else {
        const path = toNotePath(target);
        if (!path) return;
        await createNote(target, `# ${titleOf(path)}\n\n`);
      }
    },
    [paths, openNote, createNote],
  );

  const saveSettings = useCallback(
    async (s: GitHubSettings | null) => {
      const prev = settingsRef.current;
      if (!s || !prev || prev.owner !== s.owner || prev.repo !== s.repo || prev.branch !== s.branch) {
        // 다른 저장소로 바꾸면 이전 동기화 기록을 버리고 내용 비교로 다시 맞춘다
        await storage.clearBases();
      }
      await storage.setSetting('github', s);
      setSettings(s);
      setSync({ state: 'idle' });
      await reload();
    },
    [reload],
  );

  const importZip = useCallback(
    async (file: File) => {
      await flushAll();
      const live = (await storage.listNotes()).map((n) => [n.path, n.content] as const);
      const plan = planZipImport(new Uint8Array(await file.arrayBuffer()), new Map(live));
      const now = Date.now();
      // 삭제 표시만 남은 경로에 들어가는 노트는 다음 동기화 때 수정으로 처리된다
      for (const n of plan.notes) await storage.putNote({ ...n, updatedAt: now });
      await reload();
      if (plan.notes.length && settingsRef.current) scheduleSync(1000);

      const parts = [`노트 ${plan.notes.length}개를 불러왔습니다`];
      if (plan.renamed) parts.push(`이름이 겹쳐 "(가져옴)"을 붙인 노트 ${plan.renamed}개`);
      if (plan.duplicates) parts.push(`내용이 같아 건너뛴 노트 ${plan.duplicates}개`);
      if (plan.skipped) parts.push(`.md가 아니라 건너뛴 파일 ${plan.skipped}개`);
      return parts.join(' · ');
    },
    [flushAll, reload, scheduleSync],
  );

  // ---------- 표시 ----------
  const status = (() => {
    if (!settings) return { label: '로컬 전용', cls: 'local', title: '설정에서 GitHub 동기화를 켜세요' };
    if (sync.state === 'syncing') return { label: '동기화 중', cls: 'syncing', title: '' };
    if (sync.state === 'offline') return { label: unsynced ? `오프라인 · 대기 ${unsynced}` : '오프라인', cls: 'offline', title: '연결되면 자동으로 올립니다' };
    if (sync.state === 'error') return { label: '오류', cls: 'error', title: sync.message ?? '' };
    if (unsynced) return { label: `대기 ${unsynced}`, cls: 'pending', title: '곧 동기화됩니다' };
    if (sync.state === 'done') return { label: '동기화됨', cls: 'done', title: sync.at ? `마지막 동기화 ${new Date(sync.at).toLocaleTimeString('ko-KR')}` : '' };
    return { label: '대기', cls: 'pending', title: '' };
  })();

  const statusPill = (
    <button
      className={`status ${status.cls}`}
      title={status.title}
      onClick={() => {
        if (!settings) go({ view: 'settings' });
        else if (sync.state === 'error' && sync.message) {
          showToast(sync.message);
          void runSync();
        } else void runSync();
      }}
    >
      <span className="dot" />
      {status.label}
    </button>
  );

  const list = (
    <div className="panel list-panel">
      <header className="bar">
        <h1 className="bar-title brand">MD 노트</h1>
        {statusPill}
        <button className="icon-btn" onClick={() => go({ view: 'graph' })} aria-label="그래프" title="그래프">
          <Icon name="graph" />
        </button>
        <button className="icon-btn" onClick={() => go({ view: 'settings' })} aria-label="설정">
          <Icon name="settings" />
        </button>
      </header>
      <div className="search">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="전체 노트 검색"
          enterKeyHint="search"
        />
      </div>
      <ul className="note-list">
        {(results ?? notes.map((note) => ({ note, snippet: previewLine(note.content) }))).map(({ note, snippet }) => (
          <li key={note.path}>
            <button
              className={`note-item ${current?.path === note.path ? 'active' : ''}`}
              onClick={() => {
                setMode('edit');
                void openNote(note.path, { replace: nav.view === 'note' && window.innerWidth >= 900 });
              }}
            >
              <div className="note-title">
                <span>{titleOf(note.path)}</span>
                <time>{formatTime(note.updatedAt)}</time>
              </div>
              {folderOf(note.path) && <div className="note-folder">{folderOf(note.path)}</div>}
              <div className="note-snippet">{snippet || '내용 없음'}</div>
              <CardLine card={cards.get(note.path)} />
            </button>
          </li>
        ))}
        {loaded && !notes.length && (
          <li className="empty">
            아직 노트가 없습니다.
            <br />
            아래 + 버튼으로 첫 노트를 만드세요.
          </li>
        )}
        {results && !results.length && <li className="empty">"{query}" 검색 결과가 없습니다.</li>}
      </ul>
      <button className="fab secondary" onClick={() => void quickMemo()} aria-label="빠른 메모" title="빠른 메모">
        <Icon name="memo" size={22} />
      </button>
      <button className="fab" onClick={() => void createNote()} aria-label="새 노트">
        <Icon name="plus" size={28} />
      </button>
    </div>
  );

  const noteView = current ? (
    <div className="panel note-panel">
      <header className="bar">
        <button className="icon-btn back-btn" onClick={back} aria-label="목록">
          <Icon name="back" size={26} />
        </button>
        <TitleInput
          key={current.path}
          path={current.path}
          autoFocus={justCreated === current.path}
          onCommit={async (v) => {
            setJustCreated(null);
            return renameNote(current, v);
          }}
          onDone={() => editorRef.current?.focus()}
        />
        <button
          className="icon-btn text"
          onClick={() => setMode(mode === 'edit' ? 'preview' : 'edit')}
          aria-label={mode === 'edit' ? '미리보기' : '편집'}
        >
          {mode === 'edit' ? '보기' : '편집'}
        </button>
        <button
          className={`icon-btn ${infoOpen ? 'on' : ''}`}
          onClick={() => {
            // 키보드를 내려야 아래 카드 패널이 보인다
            if (!infoOpen) (document.activeElement as HTMLElement | null)?.blur();
            setInfoOpen(!infoOpen);
          }}
          aria-label="노트 정보"
          aria-pressed={infoOpen}
          title="노트 정보"
        >
          <Icon name="info" size={21} />
        </button>
        <button className="icon-btn" onClick={() => void deleteNote(current)} aria-label="삭제">
          <Icon name="trash" size={20} />
        </button>
      </header>
      {mode === 'edit' && (
        <div className="toolbar" onPointerDown={(e) => e.preventDefault()}>
          <button onClick={() => editorRef.current?.wrap('[[', ']]')}>[[링크]]</button>
          <button onClick={() => editorRef.current?.linePrefix('# ')}>제목</button>
          <button onClick={() => editorRef.current?.linePrefix('- ')}>목록</button>
          <button onClick={() => editorRef.current?.linePrefix('- [ ] ')}>할 일</button>
          <button onClick={() => editorRef.current?.wrap('**', '**')}>굵게</button>
          <button onClick={() => editorRef.current?.wrap('`', '`')}>코드</button>
        </div>
      )}
      <div className="note-body">
        {mode === 'edit' ? (
          <Editor
            ref={editorRef}
            docKey={current.path}
            value={current.content}
            onChange={(v) => updateContent(current.path, v)}
            linkOptions={linkOptions}
            autoFocus={focusBody === current.path}
          />
        ) : (
          <Preview content={current.content} exists={linkExists} onLink={(t) => void followLink(t)} />
        )}
      </div>
      {card && (
        <details className="backlinks" open={infoOpen} onToggle={(e) => setInfoOpen(e.currentTarget.open)}>
          <summary>
            연결 {card.links.length} · 백링크 {card.backlinks.length}
            {card.tags.length > 0 && ` · 태그 ${card.tags.length}`}
          </summary>
          <p className="card-facts">
            {card.created && `작성 ${displayDate(card.created)} · `}
            수정 {new Date(card.updatedAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}
          </p>
          {card.tags.length > 0 && (
            <div className="card-section">
              <h3>태그</h3>
              <div className="chips">
                {card.tags.map((t) => (
                  <button key={t} className="chip" onClick={() => { setQuery('#' + t); go({ view: 'list' }); }}>
                    #{t}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="card-section">
            <h3>이 노트가 링크한 노트</h3>
            {card.links.length || card.missing.length ? (
              <div className="chips">
                {card.links.map((p) => (
                  <button key={p} className="chip" onClick={() => void openNote(p)}>{stemOf(p)}</button>
                ))}
                {card.missing.map((t) => (
                  <button key={t} className="chip missing" title="아직 없는 노트 (누르면 만듭니다)" onClick={() => void followLink(t)}>
                    {t}
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted small">없음. 본문에 [[노트 제목]]을 쓰면 연결됩니다.</p>
            )}
          </div>
          <div className="card-section">
            <h3>백링크 (이 노트를 링크한 노트)</h3>
            {card.backlinks.length ? (
              <div className="chips">
                {card.backlinks.map((p) => (
                  <button key={p} className="chip" onClick={() => void openNote(p)}>{stemOf(p)}</button>
                ))}
              </div>
            ) : (
              <p className="muted small">없음</p>
            )}
          </div>
          <button className="btn" onClick={() => go({ view: 'graph', path: card.path })}>
            그래프에서 보기
          </button>
        </details>
      )}
    </div>
  ) : (
    <div className="panel note-panel placeholder-panel">
      <p className="muted">노트를 선택하거나 새로 만드세요.</p>
    </div>
  );

  const main =
    nav.view === 'graph' ? (
      <GraphView
        key={nav.path ?? ''}
        cards={cards}
        center={nav.path}
        onOpen={(p) => {
          setMode('edit');
          void openNote(p);
        }}
        onBack={back}
      />
    ) : nav.view === 'settings' ? (
      <Settings
        settings={settings}
        noteCount={notes.length}
        onSave={saveSettings}
        onExport={() => exportZip(notes)}
        onImport={importZip}
        onBack={back}
      />
    ) : (
      noteView
    );

  return (
    <div className={`app view-${nav.view}`}>
      {list}
      {main}
      {toast && (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  );
}

function TitleInput({
  path,
  autoFocus,
  onCommit,
  onDone,
}: {
  path: string;
  autoFocus?: boolean;
  onCommit: (v: string) => Promise<boolean>;
  onDone: () => void;
}) {
  const [value, setValue] = useState(stemOf(path));
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [autoFocus]);
  const commit = async () => {
    if (value.trim() === stemOf(path)) return;
    const ok = await onCommit(value);
    if (!ok) setValue(stemOf(path));
  };
  return (
    <input
      ref={ref}
      className="title-input"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void commit().then(onDone);
        } else if (e.key === 'Escape') {
          setValue(stemOf(path));
          onDone();
        }
      }}
      enterKeyHint="done"
      aria-label="노트 제목 (폴더/제목)"
    />
  );
}

/** 목록에 보이는 노트 카드 한 줄: 작성일 · 링크 · 백링크 · 태그 */
function CardLine({ card }: { card?: NoteCard }) {
  if (!card) return null;
  // 정보가 없어도 항상 보여서, 연결이 없는 노트도 한눈에 알 수 있게 한다
  const parts: string[] = [];
  if (card.created) parts.push(`작성 ${displayDate(card.created).slice(2, 10).replace(/-/g, '.')}`);
  parts.push(`링크 ${card.links.length}`, `백링크 ${card.backlinks.length}`);
  return (
    <div className="note-card-line">
      {parts.join(' · ')}
      {card.tags.slice(0, 4).map((t) => (
        <span key={t} className="tag"> #{t}</span>
      ))}
    </div>
  );
}
