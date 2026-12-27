import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GitHubSettings, Note, SyncBase, TrashItem } from './types';
import { IndexedDBStorage } from './storage/IndexedDBStorage';
import { SyncEngine } from './sync/SyncEngine';
import { GitHubRemote } from './sync/GitHubRemote';
import { attachmentPath, pendingExtras, syncExtras, type InboxAi, type InboxRequest, type KbGraph, type KbState } from './sync/extras';
import type { EditorHandle, LinkOption } from './components/Editor';
import type { TriageInput } from './components/Panels';
import type { AskConfig } from './components/AskView';
import { ActionSheet, FolderPicker, FolderTree } from './components/FolderTree';
import { Icon } from './components/Icon';
import { TYPE_PRESETS, type PropOptions } from './lib/props';
import { extractLinks, rewriteLinks } from './lib/links';
import { buildNoteCards, makeResolver, type AiCard, type NoteCard } from './lib/cards';
import { FIXED_FOLDERS, buildTree, collectFolders, isInside, joinPath, leavesPrivate, planMoves, relinkMoved, toFolderPath } from './lib/folders';
import { folderOf, isImagePath, isWikiPath, quickMemoPath, stemOf, titleOf, toNotePath, uniquePath, wikiPathOf } from './lib/paths';
import { displayDate, newNoteContent, splitFrontmatter, updateFrontmatter, type PropValue } from './lib/frontmatter';
import { previewLine, searchNotes } from './lib/search';
import { findMentions, linkMentions, type MentionTerm } from './lib/mentions';
import { extractTasks, toggleTaskLine } from './lib/tasks';
import { extractHeadings } from './lib/outline';
import { renameTag } from './lib/tags';
import { RelatedIndex } from './lib/related';
import type { RenderContext } from './lib/markdown';
import {
  DAILY_TEMPLATE,
  contentFromTemplate,
  dailyDate,
  dailyPath,
  listTemplates,
  mergeTemplateProps,
  shiftDays,
  ymd,
  type Template,
} from './lib/templates';

// 목록 화면에 필요 없는 큰 부분은 처음 쓸 때 받는다 (설치된 앱은 미리 받아 두므로 오프라인에서도 열린다)
const loadEditor = () => import('./components/Editor');
const loadPanels = () => import('./components/Panels');
const Editor = lazy(() => loadEditor().then((m) => ({ default: m.Editor })));
const Preview = lazy(() => import('./components/Preview').then((m) => ({ default: m.Preview })));
const InfoPanel = lazy(() => import('./components/InfoPanel').then((m) => ({ default: m.InfoPanel })));
const GraphView = lazy(() => import('./components/GraphView').then((m) => ({ default: m.GraphView })));
const Settings = lazy(() => import('./components/Settings').then((m) => ({ default: m.Settings })));
const InboxView = lazy(() => loadPanels().then((m) => ({ default: m.InboxView })));
const TasksView = lazy(() => loadPanels().then((m) => ({ default: m.TasksView })));
const TagsView = lazy(() => loadPanels().then((m) => ({ default: m.TagsView })));
const TrashView = lazy(() => loadPanels().then((m) => ({ default: m.TrashView })));
const QuickSwitcher = lazy(() => loadPanels().then((m) => ({ default: m.QuickSwitcher })));
const TemplatePicker = lazy(() => loadPanels().then((m) => ({ default: m.TemplatePicker })));
const WikiView = lazy(() => loadPanels().then((m) => ({ default: m.WikiView })));
const AskView = lazy(() => import('./components/AskView').then((m) => ({ default: m.AskView })));

const storage = new IndexedDBStorage();
const SAVE_DELAY = 500;
const SYNC_AFTER_EDIT = 5000;
/** 앱을 켜 두는 동안 다른 기기의 변경을 받아 오는 간격 */
const SYNC_INTERVAL = 3 * 60_000;
const TRASH_DAYS = 30;
/** AI 제안을 기다리는 동안 확인하는 간격과, 이만큼 답이 없으면 문제로 보는 시간 */
const AI_POLL = 30_000;
const AI_TIMEOUT = 15 * 60_000;
/** 이동 뒤 "되돌리기"를 보이는 시간 */
const UNDO_TIME = 10_000;
const leaveText = (what: string) => `${what} private 폴더 밖으로 옮길까요?\n밖으로 나가면 AI 정리에 포함될 수 있습니다.`;
/** 목록을 한 번에 그리는 노트 수 */
const LIST_PAGE = 150;

type View = 'list' | 'note' | 'graph' | 'settings' | 'inbox' | 'tasks' | 'tags' | 'trash' | 'wiki' | 'ask';
type SyncState = 'idle' | 'syncing' | 'done' | 'error' | 'offline';
type SortMode = 'updated' | 'created' | 'title';
interface NavState {
  view: View;
  path?: string;
  /** 열 때 이 줄로 (할 일, 목차) */
  line?: number;
  /** 열 때 이 제목으로 (보기 화면) */
  heading?: string;
}
interface SavedSearch {
  name: string;
  query: string;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
};

function formatTime(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}

const loadPref = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem('md-notes:' + key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const savePref = (key: string, v: unknown) => localStorage.setItem('md-notes:' + key, JSON.stringify(v));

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
  /** 노트 아래 정보 패널 펼침 */
  const [infoOpen, setInfoOpen] = useState(false);
  /** 아무것도 쓰지 않고 나가면 지울 빠른 메모 */
  const quickMemos = useRef(new Set<string>());
  const [toast, setToast] = useState<string | null>(null);
  /** 방금 한 이동을 되돌리는 알림 */
  const [undo, setUndo] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [kb, setKb] = useState<KbState | null>(null);
  const [kbGraph, setKbGraph] = useState<KbGraph | null>(null);
  const [inboxAi, setInboxAi] = useState<InboxAi | null>(null);
  const [inboxRequest, setInboxRequest] = useState<InboxRequest | null>(null);
  const [askConfig, setAskConfig] = useState<AskConfig | null>(null);
  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [sort, setSort] = useState<SortMode>(() => loadPref('sort', 'updated'));
  const [folder, setFolder] = useState<string>(() => loadPref('folder', ''));
  /** 목록 모양: 최근순 목록 또는 폴더 트리 */
  const [listMode, setListMode] = useState<'list' | 'tree'>(() => loadPref('listMode', 'list'));
  const [openFolders, setOpenFolders] = useState<string[]>(() => loadPref('openFolders', []));
  /** 아직 노트가 없는 폴더 (GitHub에는 빈 폴더가 없으므로 이 기기에만 둔다) */
  const [emptyFolders, setEmptyFolders] = useState<string[]>(() => loadPref('emptyFolders', []));
  /** 열린 메뉴: 폴더 메뉴, 노트 메뉴, 옮길 폴더 고르기 */
  const [sheet, setSheet] = useState<{ kind: 'folder' | 'note' | 'move' | 'moveFolder'; path: string } | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const [picker, setPicker] = useState<'new' | 'insert' | null>(null);
  /** 새 노트를 만들 폴더 */
  const [newIn, setNewIn] = useState('');
  /** 휴대폰(터치)에서 편집기에 커서가 있으면 키보드 위 도구줄을 보인다 */
  const touch = useMemo(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, []);
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<number | undefined>(undefined);
  const onEditorFocus = useCallback((f: boolean) => {
    clearTimeout(typingTimer.current);
    // 도구줄 버튼을 누르는 순간 잠깐 포커스가 빠져도 깜빡이지 않게
    if (f) setTyping(true);
    else typingTimer.current = window.setTimeout(() => setTyping(false), 150);
  }, []);
  const kbBar = touch && typing && mode === 'edit';
  const [inTable, setInTable] = useState(false);
  /** 실시간 미리보기 (기기별 설정) */
  const [live, setLive] = useState<boolean>(() => loadPref('live', false));
  useEffect(() => savePref('live', live), [live]);
  const tableTools = inTable && mode === 'edit' && (
    <>
      <button className="tbl" onClick={() => editorRef.current?.table('row')}>행+</button>
      <button className="tbl" onClick={() => editorRef.current?.table('col')}>열+</button>
      <button className="tbl" onClick={() => editorRef.current?.table('delrow')}>행−</button>
      <button className="tbl" onClick={() => editorRef.current?.table('delcol')}>열−</button>
      <button className="tbl" onClick={() => editorRef.current?.table('format')}>표 맞춤</button>
    </>
  );
  // iPhone은 키보드가 올라와도 화면 높이가 줄지 않아서, 보이는 높이에 앱을 맞춘다 (도구줄이 키보드 바로 위에 오게)
  useEffect(() => {
    const vv = window.visualViewport;
    if (!touch || !vv) return;
    const fit = () => {
      document.documentElement.style.setProperty('--vvh', `${Math.round(vv.height * vv.scale)}px`);
      if (vv.offsetTop > 0 && vv.scale === 1) window.scrollTo(0, 0);
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  }, [touch]);

  const pending = useRef(new Map<string, { note: Note; timer: number }>());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const editorRef = useRef<EditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachmentUrls = useRef(new Map<string, string>());

  useEffect(() => savePref('sort', sort), [sort]);
  useEffect(() => savePref('folder', folder), [folder]);
  useEffect(() => savePref('listMode', listMode), [listMode]);
  useEffect(() => savePref('openFolders', openFolders), [openFolders]);
  useEffect(() => savePref('emptyFolders', emptyFolders), [emptyFolders]);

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
  /** 다른 기기와 동시에 올려 취소된 뒤 곧바로 다시 시도한 횟수 */
  const staleRetry = useRef(0);
  const lastSync = useRef(0);

  const runSync = useCallback(async () => {
    clearTimeout(syncTimer.current);
    syncTimer.current = undefined;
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
      const remote = new GitHubRemote(cfg);
      // 노트와 첨부를 커밋 하나로 올린다
      const engine = new SyncEngine(storage, remote, {
        shouldSkip: (p) => pending.current.has(p),
        extra: () => pendingExtras(storage, remote.others),
      });
      const r = await engine.sync();
      // AI 카드(kb/notes.jsonl) 받기
      const x = await syncExtras(storage, remote, { upload: false });
      if (x.kbChanged) {
        setKb((await storage.getSetting<KbState>('kb')) ?? null);
        setKbGraph((await storage.getSetting<KbGraph>('kbGraph')) ?? null);
        setInboxAi((await storage.getSetting<InboxAi>('inboxAi')) ?? null);
      }
      setInboxRequest((await storage.getSetting<InboxRequest>('inboxRequest')) ?? null);
      await reload();
      lastSync.current = Date.now();
      if (r.stale && staleRetry.current < 2) {
        // 다른 기기가 방금 올렸다: 받은 뒤 다시 올린다
        staleRetry.current++;
        again.current = true;
        setSync((s) => ({ ...s, state: 'syncing' }));
        return;
      }
      staleRetry.current = 0;
      if (r.conflicts.length) showToast(`같은 줄을 양쪽에서 고쳐 충돌 사본 ${r.conflicts.length}개를 만들었습니다`);
      else if (r.merged.length) showToast(`다른 기기의 수정과 합쳤습니다: ${r.merged.map(titleOf).join(', ')}`);
      const errors = [...r.errors, ...x.errors];
      if (errors.length) {
        setSync({ state: 'error', message: errors.map((e) => `${e.path}: ${e.message}`).join('\n'), at: Date.now() });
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
      if (!settingsRef.current) return;
      clearTimeout(syncTimer.current);
      syncTimer.current = window.setTimeout(() => void runSync(), ms);
    },
    [runSync],
  );

  // ---------- 시작 ----------
  useEffect(() => {
    void (async () => {
      setSettings((await storage.getSetting<GitHubSettings>('github')) ?? null);
      setKb((await storage.getSetting<KbState>('kb')) ?? null);
      setKbGraph((await storage.getSetting<KbGraph>('kbGraph')) ?? null);
      setInboxAi((await storage.getSetting<InboxAi>('inboxAi')) ?? null);
      setInboxRequest((await storage.getSetting<InboxRequest>('inboxRequest')) ?? null);
      setAskConfig((await storage.getSetting<AskConfig>('anthropic')) ?? null);
      setSaved((await storage.getSetting<SavedSearch[]>('savedSearches')) ?? []);
      // 30일 지난 휴지통 비우기
      const limit = Date.now() - TRASH_DAYS * 86400000;
      const t = ((await storage.getSetting<TrashItem[]>('trash')) ?? []).filter((x) => x.deletedAt > limit);
      await storage.setSetting('trash', t);
      setTrash(t);
      await reload();
      setLoaded(true);
      // 목록이 뜬 뒤 쉬는 틈에 편집기와 보기 화면을 미리 받아 둔다 (노트를 열 때 기다리지 않게)
      const warm = () => void Promise.all([loadEditor(), import('./components/Preview')]).catch(() => {});
      if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 3000 });
      else setTimeout(warm, 1500);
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
      else
        // 앱을 내릴 때: 저장하고, 올릴 게 있으면 바로 올린다 (중간에 끊겨도 다음에 이어서 맞춘다)
        void (async () => {
          const hadPending = pending.current.size > 0 || syncTimer.current !== undefined;
          await flushAll();
          if (hadPending) void runSync();
        })();
    };
    // 켜 두는 동안 주기적으로 받아 오기 (화면에 보일 때만)
    const tick = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastSync.current >= SYNC_INTERVAL - 5000) void runSync();
    }, 30_000);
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
      clearInterval(tick);
    };
  }, [runSync, flushAll]);

  // ---------- 인박스 AI 제안 ----------
  /** 보낸 요청에 아직 답이 없음 */
  const aiWaiting = !!inboxRequest && !(inboxAi && inboxAi.status.request >= inboxRequest.at);
  const [aiLate, setAiLate] = useState(false);
  useEffect(() => {
    if (!aiWaiting) return setAiLate(false);
    const check = () => {
      const late = Date.now() - Date.parse(inboxRequest!.at) > AI_TIMEOUT;
      setAiLate(late);
      // 오래 답이 없으면 평소 간격으로만 확인한다
      if (!late && document.visibilityState === 'visible') void runSync();
    };
    setAiLate(Date.now() - Date.parse(inboxRequest!.at) > AI_TIMEOUT);
    const t = window.setInterval(check, AI_POLL);
    return () => clearInterval(t);
  }, [aiWaiting, inboxRequest?.at, runSync]);
  const requestInboxAi = useCallback(async () => {
    const req: InboxRequest = { at: new Date().toISOString(), sent: false };
    await storage.setSetting('inboxRequest', req);
    setInboxRequest(req);
    void runSync();
  }, [runSync]);

  // ---------- 파생 데이터 ----------
  const notes = useMemo(
    () => allNotes.filter((n) => !n.deleted).sort((a, b) => b.updatedAt - a.updatedAt),
    [allNotes],
  );
  const notesByPath = useMemo(() => new Map(notes.map((n) => [n.path, n])), [notes]);
  const paths = useMemo(() => notes.map((n) => n.path), [notes]);
  const current = nav.view === 'note' && nav.path ? notesByPath.get(nav.path) : undefined;

  const unsynced = useMemo(
    () =>
      allNotes.filter((n) => {
        const b = bases.get(n.path);
        return n.deleted ? !!b : !b || b.content !== n.content;
      }).length,
    [allNotes, bases],
  );

  const aiMap = useMemo(() => (kb ? new Map<string, AiCard>(kb.cards.map((c) => [c.path, c])) : undefined), [kb]);
  const isFresh = useCallback(
    (path: string, sha?: string) => {
      const b = bases.get(path);
      return !!b && b.sha === sha && notesByPath.get(path)?.content === b.content;
    },
    [bases, notesByPath],
  );
  /** 메모가 바뀌지 않은 제안만 */
  const suggestions = useMemo(
    () => new Map((inboxAi?.suggestions ?? []).filter((s) => isFresh(s.path, s.sha)).map((s) => [s.path, s])),
    [inboxAi, isFresh],
  );
  const cards = useMemo(() => buildNoteCards(notes, aiMap, isFresh), [notes, aiMap, isFresh]);
  const card = current ? cards.get(current.path) : undefined;
  const aliasMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of cards.values()) if (c.aliases.length) m.set(c.path, c.aliases);
    return m;
  }, [cards]);
  const resolve = useMemo(() => makeResolver(paths, aliasMap), [paths, aliasMap]);

  const folders = useMemo(() => collectFolders(paths, emptyFolders), [paths, emptyFolders]);
  // 노트가 들어온 폴더는 더 이상 빈 폴더로 기억하지 않는다. 사라진 폴더로 거르고 있으면 전체로 되돌린다
  useEffect(() => {
    if (!loaded) return;
    setEmptyFolders((prev) => {
      const next = prev.filter((f) => !paths.some((p) => isInside(p, f)));
      return next.length === prev.length ? prev : next;
    });
    setFolder((f) => (f && !folders.includes(f) ? '' : f));
  }, [loaded, paths, folders]);

  const propOptions = useMemo<PropOptions>(() => {
    const types = new Set(TYPE_PRESETS);
    const projects = new Set<string>();
    const people = new Set<string>();
    for (const c of cards.values()) {
      if (c.type) types.add(c.type);
      if (c.project) projects.add(c.project);
      c.people.forEach((x) => people.add(x));
    }
    return { types: [...types], projects: [...projects].sort(), people: [...people].sort() };
  }, [cards]);

  /** 목록을 거르는 폴더 (트리에서는 거르지 않는다) */
  const filter = listMode === 'tree' ? '' : folder;
  const inFolder = useCallback((p: string) => !filter || isInside(p, filter), [filter]);

  const allSorted = useMemo(() => {
    const list = [...notes];
    const key = (n: Note) => {
      const c = cards.get(n.path);
      if (sort === 'title') return titleOf(n.path);
      if (sort === 'created') return c?.created ?? new Date(n.updatedAt).toISOString();
      return n.updatedAt;
    };
    list.sort((a, b) => {
      const pa = cards.get(a.path)?.pinned ? 1 : 0;
      const pb = cards.get(b.path)?.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ka = key(a);
      const kb2 = key(b);
      if (sort === 'title') return String(ka).localeCompare(String(kb2), 'ko');
      return ka < kb2 ? 1 : ka > kb2 ? -1 : 0;
    });
    return list;
  }, [notes, cards, sort]);
  const sortedNotes = useMemo(
    // AI 위키는 위키 화면에서 본다 (폴더로 wiki를 고르면 목록에도 보인다)
    () => allSorted.filter((n) => inFolder(n.path) && (!isWikiPath(n.path) || filter.startsWith('wiki'))),
    [allSorted, inFolder, filter],
  );
  const tree = useMemo(() => (listMode === 'tree' ? buildTree(allSorted, folders) : null), [listMode, allSorted, folders]);
  const openSet = useMemo(() => new Set(openFolders), [openFolders]);
  /** 폴더와 그 상위 폴더를 트리에서 펼친다 */
  const reveal = useCallback((f: string) => {
    if (f) setOpenFolders((prev) => [...new Set([...prev, ...collectFolders([], [f])])]);
  }, []);

  const results = useMemo(
    () => (query.trim() ? searchNotes(notes, query, cards).filter((h) => inFolder(h.note.path)) : null),
    [notes, query, cards, inFolder],
  );

  const wikiPages = useMemo(
    () =>
      notes
        .filter((n) => isWikiPath(n.path))
        .map((n) => {
          const c = cards.get(n.path);
          return { path: n.path, title: titleOf(n.path).replace(/ \(위키\)$/, ''), summary: c?.summary ?? '', notes: c?.links.filter((l) => !isWikiPath(l)).length ?? 0 };
        }),
    [notes, cards],
  );
  const inboxCount = useMemo(() => paths.filter((p) => p.startsWith('inbox/')).length, [paths]);
  const openTasks = useMemo(() => [...cards.values()].reduce((n, c) => n + c.tasks.open, 0), [cards]);

  const linkOptions = useCallback((): LinkOption[] => {
    const count = new Map<string, number>();
    for (const p of paths) count.set(titleOf(p), (count.get(titleOf(p)) ?? 0) + 1);
    const opts: LinkOption[] = paths
      .filter((p) => p !== current?.path)
      .map((p) => ({
        label: (count.get(titleOf(p)) ?? 0) > 1 ? stemOf(p) : titleOf(p),
        detail: folderOf(p) || undefined,
      }));
    for (const [p, list] of aliasMap) {
      if (p === current?.path) continue;
      for (const a of list) opts.push({ label: a, detail: `→ ${titleOf(p)}` });
    }
    return opts;
  }, [paths, aliasMap, current?.path]);

  // 링크 안 된 언급 (정보 패널을 열었을 때만 계산)
  const mentionTerms = useMemo<MentionTerm[]>(
    () =>
      [...cards.values()].flatMap((c) => [
        { term: c.title, target: c.path, title: c.title },
        ...c.aliases.map((a) => ({ term: a, target: c.path, title: c.title })),
      ]),
    [cards],
  );
  const mentionsOut = useMemo(
    () =>
      infoOpen && current
        ? findMentions(current.content, mentionTerms.filter((t) => t.target !== current.path))
        : [],
    [infoOpen, current, mentionTerms],
  );
  const mentionsIn = useMemo(() => {
    if (!infoOpen || !card) return [];
    const terms = mentionTerms.filter((t) => t.target === card.path);
    return notes
      .filter((n) => n.path !== card.path && !isWikiPath(n.path))
      .map((n) => ({ path: n.path, count: findMentions(n.content, terms).length }))
      .filter((x) => x.count > 0);
  }, [infoOpen, card, notes, mentionTerms]);

  // 관련 노트: 정보 패널을 열었을 때만, 바뀐 노트만 다시 계산
  const relatedIndex = useRef<RelatedIndex | null>(null);
  const curPath = current?.path;
  const related = useMemo(() => {
    if (!infoOpen || !curPath) return undefined;
    relatedIndex.current ??= new RelatedIndex();
    relatedIndex.current.update(notes);
    return relatedIndex.current.find(curPath, cards);
  }, [infoOpen, curPath, notes, cards]);

  // 열려 있던 노트가 다른 기기에서 삭제되면 목록으로
  useEffect(() => {
    if (loaded && nav.view === 'note' && nav.path && !current && !pending.current.has(nav.path)) {
      setNav({ view: 'list' });
      history.replaceState({ view: 'list' }, '');
    }
  }, [loaded, nav, current]);

  // ---------- 이동 ----------
  const go = useCallback((next: NavState) => {
    history.pushState(next, '');
    setNav(next);
  }, []);

  const back = useCallback(() => {
    if (history.state && (history.state as NavState).view !== 'list') history.back();
    else setNav({ view: 'list' });
  }, []);

  const openNote = useCallback(
    async (path: string, opts?: { replace?: boolean; line?: number; heading?: string }) => {
      await flushAll();
      const next: NavState = { view: 'note', path, line: opts?.line, heading: opts?.heading };
      if (opts?.heading || isWikiPath(path)) setMode('preview');
      if (opts?.replace) {
        history.replaceState(next, '');
        setNav(next);
      } else go(next);
    },
    [flushAll, go],
  );

  // 할 일·목차에서 열면 그 줄로
  useEffect(() => {
    if (nav.view !== 'note' || nav.line === undefined || mode !== 'edit') return;
    const t = setTimeout(() => editorRef.current?.gotoLine(nav.line!), 60);
    return () => clearTimeout(t);
  }, [nav, mode]);

  // ---------- 노트 내용 ----------
  const contentOf = useCallback(
    (path: string) => pending.current.get(path)?.note.content ?? notesByPath.get(path)?.content ?? '',
    [notesByPath],
  );

  const updateContent = useCallback(
    (path: string, content: string) => {
      const note: Note = { path, content, updatedAt: Date.now() };
      setAllNotes((prev) => prev.map((n) => (n.path === path ? note : n)));
      const old = pending.current.get(path);
      if (old) clearTimeout(old.timer);
      const timer = window.setTimeout(() => void flushOne(path), SAVE_DELAY);
      pending.current.set(path, { note, timer });
      scheduleSync(SYNC_AFTER_EDIT);
    },
    [flushOne, scheduleSync],
  );

  const updateProps = useCallback(
    (path: string, updates: Record<string, PropValue>) => updateContent(path, updateFrontmatter(contentOf(path), updates)),
    [contentOf, updateContent],
  );

  const createNote = useCallback(
    async (desired?: string, body = '', fullContent?: string, dir = '') => {
      const base = (desired && toNotePath(desired)) || joinPath(dir, '제목 없음.md');
      // 삭제 표시만 남은 경로는 새 노트로 덮어써도 된다 (다음 동기화 때 수정으로 처리됨)
      const path = uniquePath(base, (p) => notesByPath.has(p));
      const now = new Date();
      await storage.putNote({ path, content: fullContent ?? newNoteContent(body, now), updatedAt: now.getTime() });
      await reload();
      reveal(folderOf(path));
      setMode('edit');
      setJustCreated(desired ? null : path);
      if (desired) setFocusBody(path);
      await openNote(path);
      scheduleSync(SYNC_AFTER_EDIT);
      return path;
    },
    [notesByPath, reload, openNote, scheduleSync, reveal],
  );

  /** 제목을 묻지 않고 inbox/날짜 시각.md 를 만들어 바로 쓰기 시작한다 */
  const quickMemo = useCallback(
    async (body = '') => {
      const now = new Date();
      const path = quickMemoPath(now, (p) => notesByPath.has(p));
      await storage.putNote({ path, content: newNoteContent(body, now), updatedAt: now.getTime() });
      quickMemos.current.add(path);
      await reload();
      setMode('edit');
      setJustCreated(null);
      setFocusBody(path);
      await openNote(path);
      if (body) scheduleSync(SYNC_AFTER_EDIT);
    },
    [notesByPath, reload, openNote, scheduleSync],
  );

  const templates = useMemo(() => listTemplates(notes), [notes]);

  /** 데일리 노트 열기 (없으면 데일리 템플릿으로 만들기) */
  const openDaily = useCallback(
    async (day: Date, replace = false) => {
      const path = dailyPath(day);
      if (!notesByPath.has(path)) {
        const now = new Date();
        const tpl = templates.find((t) => t.name === DAILY_TEMPLATE)!;
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), now.getHours(), now.getMinutes());
        await storage.putNote({ path, content: contentFromTemplate(tpl, ymd(day), at, now), updatedAt: now.getTime() });
        await reload();
        scheduleSync(SYNC_AFTER_EDIT);
      }
      setMode('edit');
      await openNote(path, { replace });
    },
    [notesByPath, templates, reload, openNote, scheduleSync],
  );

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

  // 앱 아이콘 바로가기(./?memo=1, ./?daily=1), 다른 앱에서 공유(./?title=…&text=…&url=…)
  const launch = useRef(new URLSearchParams(location.search));
  useEffect(() => {
    if (!loaded) return;
    const q = launch.current;
    const isShare = q.has('text') || q.has('url') || q.has('title');
    if (!q.has('memo') && !q.has('daily') && !isShare) return;
    launch.current = new URLSearchParams();
    history.replaceState(history.state, '', location.pathname);
    if (q.has('daily')) return void openDaily(new Date());
    const shared = [q.get('title'), q.get('text'), q.get('url')]
      .map((v) => v?.trim())
      .filter((v, i, a) => v && a.indexOf(v) === i)
      .join('\n\n');
    void quickMemo(shared);
  }, [loaded, quickMemo, openDaily]);

  /** 노트를 옮기거나 이름을 바꾸고, 이 노트를 가리키는 링크를 고친다 */
  const relocate = useCallback(
    async (oldPath: string, desired: string, transform?: (c: string) => string) => {
      await flushAll();
      const latest = await storage.getNote(oldPath);
      if (!latest) return null;
      const now = Date.now();
      const content = transform ? transform(latest.content) : latest.content;
      if (desired === oldPath) {
        await storage.putNote({ ...latest, content, updatedAt: now });
        await reload();
        scheduleSync(1000);
        return { path: oldPath, fixed: 0 };
      }
      const next = uniquePath(desired, (p) => p !== oldPath && notesByPath.has(p));
      await storage.putNote({ path: next, content, updatedAt: now });
      if (bases.has(oldPath)) await storage.putNote({ ...latest, deleted: true, updatedAt: now });
      else await storage.removeNote(oldPath);
      const unique = !paths.some((p) => p !== oldPath && titleOf(p).toLowerCase() === titleOf(next).toLowerCase());
      let fixed = 0;
      for (const bp of cards.get(oldPath)?.backlinks ?? []) {
        if (bp === oldPath) continue;
        const n = await storage.getNote(bp);
        if (!n) continue;
        const out = rewriteLinks(n.content, oldPath, next, resolve, unique);
        if (out !== n.content) {
          await storage.putNote({ ...n, content: out, updatedAt: now });
          fixed++;
        }
      }
      await reload();
      scheduleSync(1000);
      return { path: next, fixed };
    },
    [flushAll, reload, scheduleSync, notesByPath, bases, paths, cards, resolve],
  );

  /** 아래 폴더 부분에서 정하는 offerUndo (먼저 선언된 renameNote에서 쓰려고) */
  const offerUndoRef = useRef<((text: string, moves: Map<string, string>) => void) | null>(null);
  const renameNote = useCallback(
    async (note: Note, input: string) => {
      const next = toNotePath(input);
      if (!next || next === note.path) return false;
      if (notesByPath.has(next)) {
        showToast('같은 이름의 노트가 이미 있습니다');
        return false;
      }
      if (leavesPrivate(note.path, next) && !confirm(leaveText(`"${titleOf(note.path)}" 노트를`))) return false;
      const r = await relocate(note.path, next);
      if (!r) return false;
      if (folderOf(r.path) !== folderOf(note.path)) offerUndoRef.current?.(`"${stemOf(r.path)}"(으)로 옮겼습니다${r.fixed ? ` · 노트 ${r.fixed}개의 링크 수정` : ''}`, new Map([[note.path, r.path]]));
      history.replaceState({ view: 'note', path: r.path }, '');
      setNav({ view: 'note', path: r.path });
      if (r.fixed && folderOf(r.path) === folderOf(note.path)) showToast(`다른 노트 ${r.fixed}개의 링크를 새 이름으로 고쳤습니다`);
      return true;
    },
    [notesByPath, relocate, showToast],
  );

  // ---------- 폴더 ----------
  /** 노트 여러 개를 한꺼번에 옮기고, 모든 노트의 링크가 원래 대상을 계속 가리키게 고친다 */
  const moveNotes = useCallback(
    async (wanted: [string, string][]) => {
      await flushAll();
      const live = await storage.listNotes();
      const livePaths = live.map((n) => n.path);
      const have = new Set(livePaths);
      const moves = planMoves(wanted.filter(([from]) => have.has(from)), livePaths);
      if (!moves.size) return null;
      const before = makeResolver(livePaths, aliasMap);
      const after = makeResolver(
        livePaths.map((p) => moves.get(p) ?? p),
        new Map([...aliasMap].map(([p, a]) => [moves.get(p) ?? p, a])),
      );
      const known = new Set((await storage.listBases()).map((b) => b.path));
      let fixed = 0;
      // 새 자리에 먼저 쓰고 옛 자리를 지운다 (중간에 끊겨도 내용을 잃지 않게)
      for (const n of live) {
        const to = moves.get(n.path);
        const content = relinkMoved(n.content, moves, before, after);
        if (content !== n.content) fixed++;
        // 옮기기만 한 노트는 수정 시각을 그대로 둔다 (최근순 목록이 뒤섞이지 않게)
        if (to || content !== n.content) await storage.putNote({ path: to ?? n.path, content, updatedAt: n.updatedAt });
      }
      const now = Date.now();
      const landed = new Set(moves.values());
      for (const n of live) {
        // 옮긴 다른 노트가 이 자리에 들어왔으면 지우면 안 된다
        if (!moves.has(n.path) || landed.has(n.path)) continue;
        // 동기화를 쓰면 항상 삭제 표시를 남긴다 (지금 올리는 중인 노트가 되살아나지 않게)
        if (settingsRef.current || known.has(n.path)) await storage.putNote({ ...n, deleted: true, updatedAt: now });
        else await storage.removeNote(n.path);
      }
      await reload();
      const at = history.state as NavState | null;
      const to = at?.view === 'note' && at.path ? moves.get(at.path) : undefined;
      if (to) {
        const next: NavState = { view: 'note', path: to };
        history.replaceState(next, '');
        setNav(next);
      }
      scheduleSync(1000);
      return { moves, fixed };
    },
    [flushAll, aliasMap, reload, scheduleSync],
  );

  const moveNotesRef = useRef(moveNotes);
  moveNotesRef.current = moveNotes;

  /**
   * 이동 결과를 알리고 10초 동안 "되돌리기"를 보인다.
   * 옮긴 노트를 그대로 거꾸로 옮기므로, 그사이 고친 내용은 남는다.
   * @param made 이동하면서 생긴 빈 폴더 기록 (되돌릴 때 지운다)
   */
  const offerUndo = useCallback(
    (text: string, moves: Map<string, string>, made: string[] = [], after?: (back?: Map<string, string>) => Promise<void>) => {
      const emptyBefore = emptyFolders;
      const openBefore = openFolders;
      const folderBefore = folder;
      setToast(null);
      setUndo({
        text,
        run: async () => {
          setUndo(null);
          const r = moves.size ? await moveNotesRef.current([...moves].map(([from, to]) => [to, from])) : null;
          await after?.(r?.moves);
          setEmptyFolders((prev) => [...new Set([...prev.filter((f) => !made.includes(f)), ...emptyBefore])]);
          setOpenFolders(openBefore);
          setFolder(folderBefore);
          const missed = moves.size - (r?.moves.size ?? 0);
          showToast(`이동을 되돌렸습니다${missed ? ` · 이미 없어진 노트 ${missed}개는 제외` : ''}`);
        },
      });
    },
    [emptyFolders, openFolders, folder, showToast],
  );
  offerUndoRef.current = offerUndo;
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), UNDO_TIME);
    return () => clearTimeout(t);
  }, [undo]);

  const moveNote = useCallback(
    async (path: string, dir: string) => {
      const wanted = joinPath(dir, `${titleOf(path)}.md`);
      if (leavesPrivate(path, wanted) && !confirm(leaveText(`"${titleOf(path)}" 노트를`))) return;
      const r = await moveNotes([[path, wanted]]);
      if (!r) return;
      reveal(dir);
      const to = r.moves.get(path)!;
      const renamed = titleOf(to) !== titleOf(path) ? ` · 같은 이름이 있어 "${titleOf(to)}"(으)로 바꿨습니다` : '';
      offerUndo(`${dir ? `"${dir}" 폴더로` : '맨 위로'} 옮겼습니다${renamed}${r.fixed ? ` · 노트 ${r.fixed}개의 링크 수정` : ''}`, r.moves);
    },
    [moveNotes, reveal, offerUndo],
  );

  const createFolder = useCallback(
    (parent: string) => {
      const input = prompt(parent ? `"${parent}" 안에 만들 폴더 이름` : '새 폴더 이름')?.trim();
      if (!input) return;
      const name = toFolderPath(input);
      if (!name) return showToast('쓸 수 없는 폴더 이름입니다');
      const path = joinPath(parent, name);
      if (folders.includes(path)) showToast('같은 이름의 폴더가 이미 있습니다');
      else setEmptyFolders((prev) => [...prev, path]);
      reveal(path);
    },
    [folders, reveal, showToast],
  );

  /** 폴더를 통째로 next 경로로 옮긴다 (이름 바꾸기, 다른 폴더로 이동). 취소하면 null */
  const relocateFolder = useCallback(
    async (dir: string, next: string) => {
      if (isWikiPath(next + '/')) {
        showToast('wiki 폴더는 AI가 쓰는 곳이라 옮겨 넣을 수 없습니다');
        return null;
      }
      if (leavesPrivate(dir, next) && !confirm(leaveText(`"${dir}" 폴더를`))) return null;
      if (folders.includes(next) && !confirm(`"${next}" 폴더가 이미 있습니다. 두 폴더를 합칠까요?`)) return null;
      const swap = (p: string) => (p === dir || isInside(p, dir) ? next + p.slice(dir.length) : p);
      const r = await moveNotes(paths.filter((p) => isInside(p, dir)).map((p) => [p, swap(p)]));
      setEmptyFolders((prev) => [...new Set(prev.map(swap))]);
      setOpenFolders((prev) => [...new Set(prev.map(swap))]);
      setFolder(swap);
      const made = emptyFolders.map(swap).filter((f) => !emptyFolders.includes(f));
      return { fixed: r?.fixed ?? 0, moves: r?.moves ?? new Map<string, string>(), made };
    },
    [folders, paths, emptyFolders, moveNotes, showToast],
  );

  const moveFolder = useCallback(
    async (dir: string, parent: string) => {
      const next = joinPath(parent, dir.slice(dir.lastIndexOf('/') + 1));
      const r = await relocateFolder(dir, next);
      if (!r) return;
      reveal(parent);
      offerUndo(`"${dir}" 폴더를 ${parent ? `"${parent}" 안으로` : '맨 위로'} 옮겼습니다${r.fixed ? ` · 노트 ${r.fixed}개의 링크 수정` : ''}`, r.moves, r.made);
    },
    [relocateFolder, reveal, offerUndo],
  );

  const renameFolder = useCallback(
    async (dir: string) => {
      const old = titleOf(dir);
      const input = prompt('폴더 이름', old)?.trim();
      if (!input || input === old) return;
      const name = input.includes('/') ? null : toFolderPath(input);
      if (!name) return showToast('쓸 수 없는 폴더 이름입니다');
      const next = joinPath(folderOf(dir), name);
      if (next === dir) return;
      const r = await relocateFolder(dir, next);
      if (!r) return;
      offerUndo(`폴더 이름을 "${name}"(으)로 바꿨습니다${r.fixed ? ` · 노트 ${r.fixed}개의 링크 수정` : ''}`, r.moves, r.made);
    },
    [relocateFolder, offerUndo, showToast],
  );

  const deleteFolder = useCallback(
    async (dir: string) => {
      const count = paths.filter((p) => isInside(p, dir)).length;
      if (count && !confirm(`"${dir}" 폴더를 지우고 안의 노트 ${count}개를 휴지통으로 옮길까요?`)) return;
      await flushAll();
      const inside = (await storage.listNotes()).filter((n) => isInside(n.path, dir));
      if (inside.length) {
        const now = Date.now();
        const known = new Set((await storage.listBases()).map((b) => b.path));
        // 휴지통에 먼저 넣고 지운다
        const nextTrash = [...inside.map((n) => ({ path: n.path, content: n.content, deletedAt: now })), ...trash];
        await storage.setSetting('trash', nextTrash);
        setTrash(nextTrash);
        for (const n of inside) {
          if (settingsRef.current || known.has(n.path)) await storage.putNote({ ...n, deleted: true, updatedAt: now });
          else await storage.removeNote(n.path);
        }
        await reload();
        scheduleSync(1000);
      }
      const outside = (f: string) => f !== dir && !isInside(f, dir);
      setEmptyFolders((prev) => prev.filter(outside));
      setOpenFolders((prev) => prev.filter(outside));
      showToast(inside.length ? `노트 ${inside.length}개를 휴지통으로 옮겼습니다` : `"${dir}" 폴더를 지웠습니다`);
    },
    [paths, flushAll, trash, reload, scheduleSync, showToast],
  );

  const triage = useCallback(
    async (path: string, input: TriageInput) => {
      const name = toNotePath(input.folder ? `${input.folder}/${input.title}` : input.title);
      if (!name) {
        showToast('쓸 수 없는 제목입니다');
        return;
      }
      const original = contentOf(path);
      const links = (input.links ?? []).filter((l) => {
        const to = resolve(l);
        return to && to !== path && !extractLinks(original).some((x) => resolve(x) === to);
      });
      const r = await relocate(path, name, (c) => {
        const { meta } = splitFrontmatter(c);
        const tags = [...new Set([...(meta.tags ? meta.tags.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean) : []), ...input.tags])];
        const out = updateFrontmatter(c, { type: input.type || null, tags });
        return links.length ? `${out.replace(/\s+$/, '')}\n\n관련: ${links.map((l) => `[[${l}]]`).join(' ')}\n` : out;
      });
      if (!r) return;
      const applied = (await storage.getNote(r.path))?.content;
      offerUndo(
        `"${stemOf(r.path)}"(으)로 정리했습니다${r.fixed ? ` · 링크 ${r.fixed}곳 수정` : ''}`,
        r.path === path ? new Map() : new Map([[path, r.path]]),
        [],
        async (back) => {
          // 속성·태그·연결도 되돌린다. 그사이 고친 메모는 내용을 건드리지 않는다
          const n = await storage.getNote(back?.get(r.path) ?? path);
          if (!n || n.deleted || n.content !== applied) return;
          await storage.putNote({ ...n, content: original });
          await reload();
        },
      );
    },
    [relocate, contentOf, resolve, offerUndo, reload, showToast],
  );

  const deleteNote = useCallback(
    async (path: string, ask = true) => {
      if (ask && !confirm(`"${titleOf(path)}" 노트를 휴지통으로 옮길까요?`)) return;
      await flushOne(path);
      const note = await storage.getNote(path);
      if (!note) return;
      const item: TrashItem = { path, content: note.content, deletedAt: Date.now() };
      const nextTrash = [item, ...trash];
      await storage.setSetting('trash', nextTrash);
      setTrash(nextTrash);
      if (bases.has(path)) await storage.putNote({ ...note, deleted: true, updatedAt: Date.now() });
      else await storage.removeNote(path);
      await reload();
      if (nav.view === 'note' && nav.path === path) back();
      scheduleSync(1000);
    },
    [flushOne, trash, bases, reload, nav, back, scheduleSync],
  );

  const restoreTrash = useCallback(
    async (item: TrashItem) => {
      const path = uniquePath(item.path, (p) => notesByPath.has(p));
      await storage.putNote({ path, content: item.content, updatedAt: Date.now() });
      const nextTrash = trash.filter((t) => t !== item);
      await storage.setSetting('trash', nextTrash);
      setTrash(nextTrash);
      await reload();
      scheduleSync(1000);
      showToast(`"${stemOf(path)}"을(를) 되살렸습니다`);
    },
    [notesByPath, trash, reload, scheduleSync, showToast],
  );

  const setTrashList = useCallback(async (list: TrashItem[]) => {
    await storage.setSetting('trash', list);
    setTrash(list);
  }, []);

  const followLink = useCallback(
    async (target: string, heading?: string) => {
      const found = resolve(target);
      if (found) {
        await openNote(found, { heading });
      } else {
        const path = toNotePath(target);
        if (!path) return;
        await createNote(target, `# ${titleOf(path)}\n\n`);
      }
    },
    [resolve, openNote, createNote],
  );

  const toggleTask = useCallback(
    (path: string, line: number) => updateContent(path, toggleTaskLine(contentOf(path), line)),
    [contentOf, updateContent],
  );

  const renameTagAll = useCallback(
    async (from: string, to: string) => {
      await flushAll();
      let n = 0;
      const now = Date.now();
      for (const note of await storage.listNotes()) {
        const out = renameTag(note.content, from, to);
        if (out !== note.content) {
          await storage.putNote({ ...note, content: out, updatedAt: now });
          n++;
        }
      }
      await reload();
      scheduleSync(1000);
      showToast(`노트 ${n}개에서 #${from} → #${to}`);
      return n;
    },
    [flushAll, reload, scheduleSync, showToast],
  );

  // ---------- 첨부 ----------
  const loadAttachment = useCallback(async (path: string) => {
    const cached = attachmentUrls.current.get(path);
    if (cached) return cached;
    let file = await storage.getFile(path);
    const cfg = settingsRef.current;
    if (!file && cfg && navigator.onLine) {
      try {
        const buf = await new GitHubRemote(cfg).readRaw(path);
        const ext = path.split('.').pop()!.toLowerCase();
        file = { path, data: new Blob([buf], { type: MIME[ext] ?? 'application/octet-stream' }), uploaded: true };
        await storage.putFile(file);
      } catch {
        return undefined;
      }
    }
    if (!file) return undefined;
    const url = URL.createObjectURL(file.data);
    attachmentUrls.current.set(path, url);
    return url;
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      const links: string[] = [];
      for (const f of files) {
        if (f.size > 20 * 1024 * 1024) {
          showToast(`${f.name}: 20MB보다 큰 파일은 넣을 수 없습니다`);
          continue;
        }
        const path = attachmentPath(f);
        if (!isImagePath(path)) continue;
        await storage.putFile({ path, data: f, uploaded: false });
        links.push(`![[${path}]]`);
      }
      if (links.length) {
        editorRef.current?.insert(links.join('\n') + '\n');
        scheduleSync(SYNC_AFTER_EDIT);
      }
    },
    [showToast, scheduleSync],
  );

  // ---------- 템플릿, 쪼개기 ----------
  const pickTemplate = useCallback(
    async (tpl: Template | null) => {
      const kind = picker;
      setPicker(null);
      const now = new Date();
      if (kind === 'new') {
        if (!tpl) return void createNote(undefined, '', undefined, newIn);
        const title = prompt('새 노트 제목', joinPath(newIn, `${tpl.name} ${ymd(now)}`))?.trim();
        if (!title) return;
        await createNote(title, '', contentFromTemplate(tpl, title, now));
      } else if (kind === 'insert' && current && tpl) {
        const r = mergeTemplateProps(contentOf(current.path), tpl, titleOf(current.path), now);
        if (r.content !== contentOf(current.path)) updateContent(current.path, r.content);
        // 속성 변경이 편집기에 반영된 뒤 본문을 넣는다
        setTimeout(() => editorRef.current?.insert(r.body), 50);
      }
    },
    [picker, newIn, current, createNote, contentOf, updateContent],
  );

  const splitSelection = useCallback(async () => {
    const text = editorRef.current?.selection() ?? '';
    if (!text.trim() || !current) {
      showToast('새 노트로 뺄 부분을 먼저 선택하세요');
      return;
    }
    const title = prompt('새 노트 제목', previewLine(text).replace(/[\\:*?"<>|#^[\]/]/g, ' ').trim().slice(0, 40))?.trim();
    const path = title && toNotePath(title);
    if (!path) return;
    const target = uniquePath(path, (p) => notesByPath.has(p));
    await storage.putNote({ path: target, content: newNoteContent(text, new Date()), updatedAt: Date.now() });
    editorRef.current?.replaceSelection(`[[${stemOf(target)}]]`);
    await reload();
    scheduleSync(SYNC_AFTER_EDIT);
    showToast(`"${stemOf(target)}" 노트로 뺐습니다`);
  }, [current, notesByPath, reload, scheduleSync, showToast]);

  // ---------- 설정, 백업 ----------
  const saveSettings = useCallback(
    async (s: GitHubSettings | null) => {
      const prev = settingsRef.current;
      if (!s || !prev || prev.owner !== s.owner || prev.repo !== s.repo || prev.branch !== s.branch) {
        // 다른 저장소로 바꾸면 이전 동기화 기록을 버리고 내용 비교로 다시 맞춘다
        await storage.clearBases();
        await storage.setSetting('kb', null);
        await storage.setSetting('inboxAi', null);
        await storage.setSetting('inboxRequest', null);
        setInboxAi(null);
        setInboxRequest(null);
        setKb(null);
        setKbGraph(null);
      }
      await storage.setSetting('github', s);
      setSettings(s);
      setSync({ state: 'idle' });
      await reload();
    },
    [reload],
  );

  /** 전체 백업: 노트 + 이미지 + 휴지통 + 저장한 검색 (GitHub 토큰은 넣지 않는다) */
  const exportBackup = useCallback(async () => {
    await flushAll();
    const { buildBackup, backupName, download } = await import('./lib/exportZip');
    const live = await storage.listNotes();
    const files = await Promise.all(
      (await storage.listFiles()).map(async (f) => ({ path: f.path, bytes: new Uint8Array(await f.data.arrayBuffer()) })),
    );
    const data = {
      trash: (await storage.getSetting<TrashItem[]>('trash')) ?? [],
      savedSearches: (await storage.getSetting<SavedSearch[]>('savedSearches')) ?? [],
    };
    download(buildBackup({ notes: live, files, data }), backupName());
  }, [flushAll]);

  const importZip = useCallback(
    async (file: File) => {
      await flushAll();
      const { planZipImport } = await import('./lib/importZip');
      const live = (await storage.listNotes()).map((n) => [n.path, n.content] as const);
      const haveFiles = new Set((await storage.listFiles()).map((f) => f.path));
      const plan = planZipImport(new Uint8Array(await file.arrayBuffer()), new Map(live), haveFiles);
      const now = Date.now();
      // 삭제 표시만 남은 경로에 들어가는 노트는 다음 동기화 때 수정으로 처리된다
      for (const n of plan.notes) await storage.putNote({ ...n, updatedAt: now });
      // 첨부: 원격에 없으면 다음 동기화 때 올라간다
      for (const f of plan.files) {
        const ext = f.path.split('.').pop()!.toLowerCase();
        await storage.putFile({ path: f.path, data: new Blob([f.bytes as BlobPart], { type: MIME[ext] ?? 'application/octet-stream' }), uploaded: false });
      }
      // 휴지통, 저장한 검색: 없는 것만 더한다
      let restored = 0;
      const t = plan.data.trash;
      if (Array.isArray(t)) {
        const cur = (await storage.getSetting<TrashItem[]>('trash')) ?? [];
        const key = (x: TrashItem) => `${x.path}\u0000${x.deletedAt}`;
        const have = new Set(cur.map(key));
        const add = (t as TrashItem[]).filter((x) => x && typeof x.path === 'string' && typeof x.content === 'string' && !have.has(key(x)));
        if (add.length) {
          const next = [...cur, ...add].sort((a, b) => b.deletedAt - a.deletedAt);
          await storage.setSetting('trash', next);
          setTrash(next);
          restored += add.length;
        }
      }
      const ss = plan.data.savedSearches;
      if (Array.isArray(ss)) {
        const cur = (await storage.getSetting<SavedSearch[]>('savedSearches')) ?? [];
        const names = new Set(cur.map((x) => x.name));
        const add = (ss as SavedSearch[]).filter((x) => x && typeof x.name === 'string' && typeof x.query === 'string' && !names.has(x.name));
        if (add.length) {
          const next = [...cur, ...add];
          await storage.setSetting('savedSearches', next);
          setSaved(next);
          restored += add.length;
        }
      }
      await reload();
      if (plan.notes.length || plan.files.length) scheduleSync(1000);

      const parts = [`노트 ${plan.notes.length}개를 불러왔습니다`];
      if (plan.files.length) parts.push(`이미지 ${plan.files.length}개`);
      if (restored) parts.push(`휴지통·저장한 검색 ${restored}개`);
      if (plan.renamed) parts.push(`이름이 겹쳐 "(가져옴)"을 붙인 노트 ${plan.renamed}개`);
      if (plan.duplicates) parts.push(`내용이 같아 건너뛴 노트 ${plan.duplicates}개`);
      if (plan.skipped) parts.push(`.md가 아니라 건너뛴 파일 ${plan.skipped}개`);
      return parts.join(' · ');
    },
    [flushAll, reload, scheduleSync],
  );

  const saveSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    const name = prompt('저장할 검색 이름', q)?.trim();
    if (!name) return;
    const next = [...saved.filter((s) => s.name !== name), { name, query: q }];
    await storage.setSetting('savedSearches', next);
    setSaved(next);
  }, [query, saved]);

  const removeSearch = useCallback(
    async (name: string) => {
      const next = saved.filter((s) => s.name !== name);
      await storage.setSetting('savedSearches', next);
      setSaved(next);
    },
    [saved],
  );

  /** 새 노트 창. 폴더를 정하지 않으면 목록에서 고른 폴더에 만든다 */
  const startNew = useCallback(
    (dir = filter) => {
      setNewIn(isWikiPath(dir + '/') ? '' : dir);
      setPicker('new');
    },
    [filter],
  );

  // ---------- 단축키 ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && (e.key === 'k' || e.key === 'o')) {
        e.preventDefault();
        setSwitcher(true);
      } else if (e.altKey && !mod) {
        const k = e.key.toLowerCase();
        if (k === 'n' || e.code === 'KeyN') {
          e.preventDefault();
          startNew();
        } else if (k === 'm' || e.code === 'KeyM') {
          e.preventDefault();
          void quickMemo();
        } else if (k === 'd' || e.code === 'KeyD') {
          e.preventDefault();
          void openDaily(new Date());
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickMemo, openDaily, startNew]);

  // ---------- 표시 ----------
  const previewContext = useMemo<RenderContext>(
    () => ({
      exists: (t) => !!resolve(t),
      embed: (t) => {
        const p = resolve(t);
        const n = p ? notesByPath.get(p) : undefined;
        return n ? { title: titleOf(n.path), content: n.content } : undefined;
      },
    }),
    [resolve, notesByPath],
  );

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

  const listItems = useMemo(
    () => results ?? sortedNotes.map((note) => ({ note, snippet: cards.get(note.path)?.summary ?? previewLine(note.content), terms: [] as string[] })),
    [results, sortedNotes, cards],
  );
  // 노트가 많아도 버벅이지 않게 처음엔 일부만 그리고, 끝에 닿으면 더 그린다
  const [listLimit, setListLimit] = useState(LIST_PAGE);
  useEffect(() => setListLimit(LIST_PAGE), [query, folder, sort]);
  const listEnd = useRef<HTMLLIElement>(null);
  const moreToShow = listItems.length > listLimit;
  useEffect(() => {
    const el = listEnd.current;
    if (!el || !moreToShow) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setListLimit((l) => l + LIST_PAGE), { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [moreToShow, listLimit, listMode]);

  const list = (
    <div className="panel list-panel">
      <header className="bar">
        <h1 className="bar-title brand">MD 노트</h1>
        {statusPill}
        <button className="icon-btn" onClick={() => setSwitcher(true)} aria-label="빠른 열기" title="빠른 열기 (Ctrl+K)">
          <Icon name="search" />
        </button>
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
          placeholder='검색 · #태그 type:회의록 "문구" -제외'
          enterKeyHint="search"
        />
        {query.trim() && (
          <button className="icon-btn text" onClick={() => void saveSearch()} title="이 검색 저장">
            저장
          </button>
        )}
      </div>
      <div className="nav-chips">
        <button className="chip" onClick={() => void openDaily(new Date())}>오늘</button>
        <button className="chip ask" onClick={() => go({ view: 'ask' })}>AI에게 묻기</button>
        <button className="chip" onClick={() => go({ view: 'inbox' })}>인박스 {inboxCount || ''}</button>
        <button className="chip" onClick={() => go({ view: 'tasks' })}>할 일 {openTasks || ''}</button>
        <button className="chip" onClick={() => go({ view: 'tags' })}>태그</button>
        {wikiPages.length > 0 && <button className="chip" onClick={() => go({ view: 'wiki' })}>위키 {wikiPages.length - (wikiPages.some((w) => w.path === 'wiki/위키 목차.md') ? 1 : 0) || ''}</button>}
        <button className="chip" onClick={() => go({ view: 'trash' })}>휴지통 {trash.length || ''}</button>
        {saved.map((s) => (
          <span key={s.name} className={`chip saved ${query === s.query ? 'on' : ''}`}>
            <button onClick={() => setQuery(query === s.query ? '' : s.query)} title={s.query}>★ {s.name}</button>
            <button className="x" onClick={() => confirm(`저장한 검색 "${s.name}"을 지울까요?`) && void removeSearch(s.name)} aria-label="지우기">×</button>
          </span>
        ))}
      </div>
      <div className="list-filters">
        <div className="seg" role="group" aria-label="목록 모양">
          <button className={listMode === 'list' ? 'on' : ''} aria-pressed={listMode === 'list'} onClick={() => setListMode('list')}>목록</button>
          <button className={listMode === 'tree' ? 'on' : ''} aria-pressed={listMode === 'tree'} onClick={() => setListMode('tree')}>폴더</button>
        </div>
        {listMode === 'list' ? (
          <select value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="폴더">
            <option value="">모든 폴더</option>
            {folders.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        ) : (
          <button className="new-folder" onClick={() => createFolder('')}>+ 새 폴더</button>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)} aria-label="정렬">
          <option value="updated">수정순</option>
          <option value="created">작성순</option>
          <option value="title">이름순</option>
        </select>
      </div>
      {tree && !results ? (
        <FolderTree
          root={tree}
          open={openSet}
          onToggle={(f) => setOpenFolders((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]))}
          activePath={current?.path}
          pinned={(p) => !!cards.get(p)?.pinned}
          canDrag={!touch}
          canDrop={(f) => !isWikiPath(f + '/')}
          onOpen={(p) => {
            setMode('edit');
            void openNote(p, { replace: nav.view === 'note' && window.innerWidth >= 900 });
          }}
          onNew={startNew}
          onFolderMenu={(path) => setSheet({ kind: 'folder', path })}
          onNoteMenu={(path) => setSheet({ kind: 'note', path })}
          onMove={(p, f) => void moveNote(p, f)}
          onMoveFolder={(d, parent) => void moveFolder(d, parent)}
        />
      ) : (
      <ul className="note-list">
        {listItems.slice(0, listLimit).map(({ note, snippet, terms }) => {
          const c = cards.get(note.path);
          return (
            <li key={note.path}>
              <button
                className={`note-item ${current?.path === note.path ? 'active' : ''}`}
                onClick={() => {
                  setMode('edit');
                  void openNote(note.path, { replace: nav.view === 'note' && window.innerWidth >= 900 });
                }}
              >
                <div className="note-title">
                  <span>
                    {c?.pinned && <span className="pin" aria-label="고정">📌 </span>}
                    {titleOf(note.path)}
                  </span>
                  <time>{formatTime(note.updatedAt)}</time>
                </div>
                {folderOf(note.path) && <div className="note-folder">{folderOf(note.path)}</div>}
                <div className="note-snippet">
                  {c?.aiSummary && !terms.length && <span className="ai-mark">AI </span>}
                  <Highlight text={snippet || '내용 없음'} terms={terms} />
                </div>
                <CardLine card={c} />
              </button>
            </li>
          );
        })}
        {loaded && !notes.length && (
          <li className="empty">
            아직 노트가 없습니다.
            <br />
            아래 + 버튼으로 첫 노트를 만드세요.
          </li>
        )}
        {moreToShow && (
          <li ref={listEnd} className="list-more">
            <button className="btn link" onClick={() => setListLimit((l) => l + LIST_PAGE)}>
              {listItems.length - listLimit}개 더 보기
            </button>
          </li>
        )}
        {results && !results.length && <li className="empty">"{query}" 검색 결과가 없습니다.</li>}
      </ul>
      )}
      <button className="fab secondary" onClick={() => void quickMemo()} aria-label="빠른 메모" title="빠른 메모 (Alt+M)">
        <Icon name="memo" size={22} />
      </button>
      <button className="fab" onClick={() => startNew()} aria-label="새 노트" title="새 노트 (Alt+N)">
        <Icon name="plus" size={28} />
      </button>
    </div>
  );

  const day = current ? dailyDate(current.path) : undefined;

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
            // 키보드를 내려야 아래 정보 패널이 보인다
            if (!infoOpen) (document.activeElement as HTMLElement | null)?.blur();
            setInfoOpen(!infoOpen);
          }}
          aria-label="노트 정보"
          aria-pressed={infoOpen}
          title="노트 정보"
        >
          <Icon name="info" size={21} />
        </button>
        <button className="icon-btn" onClick={() => void deleteNote(current.path)} aria-label="삭제">
          <Icon name="trash" size={20} />
        </button>
      </header>
      {isWikiPath(current.path) && (
        <div className="ai-banner">AI가 노트를 모아 만든 위키입니다. 고쳐도 다음 정리 때 다시 쓰입니다. 원문은 아래 [[링크]]의 노트에 있습니다.</div>
      )}
      {day && (
        <div className="day-nav">
          <button onClick={() => void openDaily(shiftDays(day, -1), true)}>◀ 전날</button>
          <button onClick={() => void openDaily(new Date(), true)}>오늘</button>
          <button onClick={() => void openDaily(shiftDays(day, 1), true)}>다음 날 ▶</button>
        </div>
      )}
      {mode === 'edit' && (
          <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void addFiles(files);
          }}
        />
      )}
      {mode === 'edit' && !kbBar && (
        <div className="toolbar" onPointerDown={(e) => e.preventDefault()}>
          <button onClick={() => editorRef.current?.wrap('[[', ']]')}>[[링크]]</button>
          <button onClick={() => editorRef.current?.linePrefix('# ')}>제목</button>
          <button onClick={() => editorRef.current?.linePrefix('- ')}>목록</button>
          <button onClick={() => editorRef.current?.linePrefix('- [ ] ')}>할 일</button>
          <button onClick={() => editorRef.current?.insert(` 📅 ${ymd(new Date())}`)}>기한</button>
          <button onClick={() => editorRef.current?.wrap('**', '**')}>굵게</button>
          <button onClick={() => editorRef.current?.wrap('`', '`')}>코드</button>
          <button className={live ? 'on' : ''} onClick={() => setLive(!live)} title="커서가 없는 줄을 꾸민 모양으로 보여 줍니다">실시간</button>
          {tableTools}
          <button onClick={() => fileInput.current?.click()}>이미지</button>
          <button onClick={() => editorRef.current?.table('insert')}>표</button>
          <button onClick={() => setPicker('insert')}>템플릿</button>
          <button onClick={() => void splitSelection()}>새 노트로 빼기</button>
          {!isWikiPath(current.path) && <button onClick={() => setSheet({ kind: 'move', path: current.path })}>폴더 이동</button>}
        </div>
      )}
      <div className="note-body">
        <Suspense fallback={<div className="loading">불러오는 중…</div>}>
        {mode === 'edit' ? (
          <Editor
            ref={editorRef}
            docKey={current.path}
            value={current.content}
            onChange={(v) => updateContent(current.path, v)}
            linkOptions={linkOptions}
            autoFocus={focusBody === current.path}
            onFiles={(f) => void addFiles(f)}
            onFocusChange={onEditorFocus}
            onTableChange={setInTable}
            live={live}
          />
        ) : (
          <Preview
            content={current.content}
            context={previewContext}
            onLink={(t, h) => void followLink(t, h)}
            onToggleTask={(i) => {
              const t = extractTasks(current.content)[i];
              if (t) toggleTask(current.path, t.line);
            }}
            loadAttachment={loadAttachment}
            scrollTo={nav.heading}
          />
        )}
        </Suspense>
      </div>
      {kbBar && (
        <div className="kb-bar" role="toolbar" aria-label="입력 도구" onPointerDown={(e) => e.preventDefault()}>
          {tableTools}
          <button aria-label="내어쓰기" onClick={() => editorRef.current?.command('outdent')}>⇤</button>
          <button aria-label="들여쓰기" onClick={() => editorRef.current?.command('indent')}>⇥</button>
          <button aria-label="할 일" onClick={() => editorRef.current?.command('task')}>☑</button>
          <button aria-label="링크" onClick={() => editorRef.current?.wrap('[[', ']]')}>[[ ]]</button>
          <button aria-label="태그" onClick={() => editorRef.current?.insert('#')}>#</button>
          <button aria-label="목록" onClick={() => editorRef.current?.linePrefix('- ')}>•</button>
          <button aria-label="왼쪽으로" onClick={() => editorRef.current?.command('left')}>◀</button>
          <button aria-label="오른쪽으로" onClick={() => editorRef.current?.command('right')}>▶</button>
          <button aria-label="실행 취소" onClick={() => editorRef.current?.command('undo')}>↶</button>
          <button aria-label="다시 실행" onClick={() => editorRef.current?.command('redo')}>↷</button>
          <button aria-label="기한" onClick={() => editorRef.current?.insert(` 📅 ${ymd(new Date())}`)}>📅</button>
          <button aria-label="이미지" onClick={() => fileInput.current?.click()}>🖼</button>
          <button aria-label="키보드 내리기" className="kb-close" onClick={() => editorRef.current?.blur()}>⌄</button>
        </div>
      )}
      {card && !kbBar && (
        <Suspense fallback={null}>
        <InfoPanel
          card={card}
          content={current.content}
          open={infoOpen}
          onToggle={setInfoOpen}
          options={propOptions}
          onProps={(u) => updateProps(current.path, u)}
          onOpen={(p) => void openNote(p)}
          related={related}
          onLinkRelated={(target) => {
            const t = stemOf(target);
            const label = notes.some((n) => n.path !== target && stemOf(n.path) === t) ? target.replace(/\.md$/i, '') : t;
            const c = current.content;
            updateContent(current.path, c + (c === '' || c.endsWith('\n') ? '' : '\n') + `[[${label}]]\n`);
            showToast(`[[${label}]] 링크를 끝에 걸었습니다`);
          }}
          onCreate={(t) => void followLink(t)}
          onTag={(t) => {
            setQuery('#' + t);
            go({ view: 'list' });
          }}
          onGraph={() => go({ view: 'graph', path: card.path })}
          onGotoLine={(line, id) => {
            if (mode === 'edit') editorRef.current?.gotoLine(line);
            else document.getElementById(id ?? '')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }}
          mentionsOut={mentionsOut}
          onLinkOut={() => {
            updateContent(current.path, linkMentions(current.content, mentionsOut));
            showToast(`${mentionsOut.length}곳을 링크로 바꿨습니다`);
          }}
          mentionsIn={mentionsIn}
          onLinkIn={(p) => {
            const terms = mentionTerms.filter((t) => t.target === card.path);
            const c = contentOf(p);
            updateContent(p, linkMentions(c, findMentions(c, terms)));
          }}
          history={
            settings
              ? {
                  list: () => new GitHubRemote(settings).history(current.path),
                  read: (sha) => new GitHubRemote(settings).readAt(current.path, sha),
                }
              : undefined
          }
          onRestore={(c) => {
            updateContent(current.path, c);
            showToast('이전 버전으로 되돌렸습니다');
          }}
          previewContext={previewContext}
        />
        </Suspense>
      )}
    </div>
  ) : (
    <div className="panel note-panel placeholder-panel">
      <p className="muted">노트를 선택하거나 새로 만드세요.</p>
    </div>
  );

  const openFromPanel = (p: string, line?: number) => {
    setMode('edit');
    void openNote(p, { line });
  };

  const main =
    nav.view === 'graph' ? (
      <GraphView
        key={nav.path ?? ''}
        cards={cards}
        center={nav.path}
        onOpen={(p) => openFromPanel(p)}
        onBack={back}
        kbGraph={kbGraph}
        onTopic={(t) => {
          // 위키가 있으면 위키로, 없으면 그 주제로 검색
          const w = wikiPathOf(t.label);
          if (notesByPath.has(w)) return void openNote(w);
          setQuery(t.kind === 'tag' ? `#${t.label}` : t.kind === 'person' ? `people:"${t.label}"` : t.kind === 'project' ? `project:"${t.label}"` : `"${t.label}"`);
          go({ view: 'list' });
        }}
      />
    ) : nav.view === 'settings' ? (
      <Settings
        settings={settings}
        noteCount={notes.length}
        onSave={saveSettings}
        onExport={exportBackup}
        onImport={importZip}
        onBack={back}
        kbInfo={kb ? `AI 카드 ${kb.cards.length}개 (kb/notes.jsonl)` : null}
        ask={askConfig}
        onSaveAsk={async (c) => {
          await storage.setSetting('anthropic', c);
          setAskConfig(c);
        }}
      />
    ) : nav.view === 'inbox' ? (
      <InboxView
        notes={notes}
        folders={folders.filter((f) => f !== 'inbox' && !f.startsWith('inbox/'))}
        onTriage={triage}
        suggestions={suggestions}
        excluded={(p) => !!cards.get(p)?.aiExcluded}
        ai={{
          enabled: !!settings,
          waiting: aiWaiting,
          late: aiLate,
          offline: sync.state === 'offline' || sync.state === 'error',
          error: aiWaiting ? '' : (inboxAi?.status.error ?? ''),
          remaining: inboxAi?.status.remaining ?? 0,
          onRequest: () => void requestInboxAi(),
        }}
        onOpen={(p) => openFromPanel(p)}
        onDelete={(p) => void deleteNote(p)}
        onBack={back}
      />
    ) : nav.view === 'tasks' ? (
      <TasksView notes={notes} onToggle={toggleTask} onOpen={openFromPanel} onBack={back} />
    ) : nav.view === 'tags' ? (
      <TagsView
        cards={cards}
        onSearch={(t) => {
          setQuery('#' + t);
          back();
        }}
        onRename={renameTagAll}
        onBack={back}
      />
    ) : nav.view === 'wiki' ? (
      <WikiView pages={wikiPages} onOpen={(p) => void openNote(p)} onGraph={() => go({ view: 'graph' })} onBack={back} />
    ) : nav.view === 'ask' ? (
      <AskView
        notes={notes}
        cards={cards}
        config={askConfig}
        previewContext={previewContext}
        onLink={(t) => void followLink(t)}
        onOpen={(p) => void openNote(p)}
        onSettings={() => go({ view: 'settings' })}
        onBack={back}
      />
    ) : nav.view === 'trash' ? (
      <TrashView
        items={trash}
        onRestore={(it) => void restoreTrash(it)}
        onPurge={(it) => void setTrashList(trash.filter((t) => t !== it))}
        onEmpty={() => void setTrashList([])}
        onBack={back}
      />
    ) : (
      noteView
    );

  const sheetView = sheet && (
    sheet.kind === 'move' || sheet.kind === 'moveFolder' ? (
      <FolderPicker
        isFolder={sheet.kind === 'moveFolder'}
        path={sheet.path}
        folders={folders.filter((f) => !isWikiPath(f + '/'))}
        onPick={(f) => void (sheet.kind === 'moveFolder' ? moveFolder(sheet.path, f) : moveNote(sheet.path, f))}
        onClose={() => setSheet(null)}
      />
    ) : sheet.kind === 'note' ? (
      <ActionSheet
        title={titleOf(sheet.path)}
        actions={[
          ...(isWikiPath(sheet.path) ? [] : [{ label: '폴더로 이동', run: () => setSheet({ kind: 'move', path: sheet.path }) }]),
          { label: '휴지통으로 옮기기', danger: true, run: () => void deleteNote(sheet.path) },
        ]}
        onClose={() => setSheet(null)}
      />
    ) : (
      <ActionSheet
        title={sheet.path}
        note={FIXED_FOLDERS.has(sheet.path) ? '앱이나 AI 정리에서 쓰는 폴더라 이름을 바꾸거나 옮길 수 없습니다.' : undefined}
        actions={[
          ...(isWikiPath(sheet.path + '/')
            ? []
            : [
                { label: '여기에 새 노트', run: () => startNew(sheet.path) },
                { label: '하위 폴더 만들기', run: () => createFolder(sheet.path) },
              ]),
          ...(FIXED_FOLDERS.has(sheet.path) || isInside(sheet.path, 'wiki')
            ? []
            : [
                { label: '이름 바꾸기', run: () => void renameFolder(sheet.path) },
                { label: '다른 폴더로 이동', run: () => setSheet({ kind: 'moveFolder', path: sheet.path }) },
              ]),
          { label: '폴더 삭제', danger: true, run: () => void deleteFolder(sheet.path) },
        ]}
        onClose={() => setSheet(null)}
      />
    )
  );

  return (
    <div className={`app view-${nav.view}`}>
      {list}
      <Suspense fallback={<div className="panel"><div className="loading">불러오는 중…</div></div>}>{main}</Suspense>
      <Suspense fallback={null}>
      {switcher && (
        <QuickSwitcher
          cards={cards}
          onOpen={(p) => openFromPanel(p)}
          onCreate={(t) => void createNote(t)}
          onClose={() => setSwitcher(false)}
        />
      )}
      {picker && <TemplatePicker templates={templates} mode={picker} onPick={(t) => void pickTemplate(t)} onClose={() => setPicker(null)} />}
      </Suspense>
      {sheetView}
      {toast && (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
      {undo && !toast && (
        <div className="toast undo" role="status">
          <span>{undo.text}</span>
          <button onClick={() => void undo.run()}>되돌리기</button>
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
      // 폴더는 그대로 두고 제목만 바로 쓸 수 있게 제목 부분만 고른다
      ref.current?.focus();
      ref.current?.setSelectionRange(path.lastIndexOf('/') + 1, stemOf(path).length);
    }
  }, [autoFocus]);
  /** 확인 창이 뜨거나 포커스가 옮겨 갈 때 같은 이름으로 두 번 저장하지 않게 */
  const busy = useRef(false);
  const commit = async () => {
    if (busy.current || value.trim() === stemOf(path)) return;
    busy.current = true;
    const ok = await onCommit(value);
    if (!ok) setValue(stemOf(path));
    setTimeout(() => (busy.current = false), 50);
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

/** 검색어 강조 */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const esc = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const parts = text.split(new RegExp(`(${esc})`, 'gi'));
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </>
  );
}

/** 목록에 보이는 노트 카드 한 줄 */
function CardLine({ card }: { card?: NoteCard }) {
  if (!card) return null;
  const today = new Date().toISOString().slice(0, 10);
  const parts: string[] = [];
  if (card.type) parts.push(card.type);
  if (card.status) parts.push(card.status);
  if (card.created) parts.push(`작성 ${displayDate(card.created).slice(2, 10).replace(/-/g, '.')}`);
  parts.push(`링크 ${card.links.length}`, `백링크 ${card.backlinks.length}`);
  if (card.tasks.open) parts.push(`할 일 ${card.tasks.open}`);
  return (
    <div className="note-card-line">
      {card.due && <span className={card.due < today && card.status !== '완료' ? 'due over' : 'due'}>기한 {card.due.slice(5)} · </span>}
      {parts.join(' · ')}
      {card.tags.slice(0, 4).map((t) => (
        <span key={t} className="tag"> #{t}</span>
      ))}
    </div>
  );
}
