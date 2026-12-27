import type { StorageAdapter } from '../storage/StorageAdapter';
import type { AiCard } from '../lib/cards';
import type { ExtraChanges } from './SyncEngine';

/** 노트 외 파일을 다루는 원격 연산 (GitHubRemote가 구현) */
export interface ExtraRemote {
  /** list() 때 받은 .md 아닌 파일 경로 → sha */
  others: Map<string, string>;
  readRaw(path: string): Promise<ArrayBuffer>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
}

export const KB_CARDS = 'kb/notes.jsonl';
export const KB_GRAPH = 'kb/graph.json';

/** kb/graph.json: 노트·태그·사람·개체·프로젝트 그래프 (my-notes의 tools/kb.mjs가 만든다) */
export interface KbGraphNode {
  id: string;
  kind: 'note' | 'tag' | 'person' | 'entity' | 'project';
  title: string;
}
export interface KbGraph {
  sha: string;
  nodes: KbGraphNode[];
  edges: { from: string; to: string; type: string }[];
}

export function parseKbGraph(text: string, sha: string): KbGraph {
  const v = JSON.parse(text);
  const kinds = new Set(['note', 'tag', 'person', 'entity', 'project']);
  const nodes = (Array.isArray(v?.nodes) ? v.nodes : []).filter(
    (n: KbGraphNode) => n && typeof n.id === 'string' && typeof n.title === 'string' && kinds.has(n.kind),
  );
  const edges = (Array.isArray(v?.edges) ? v.edges : []).filter(
    (e: { from: unknown; to: unknown }) => e && typeof e.from === 'string' && typeof e.to === 'string',
  );
  return { sha, nodes: nodes.map(({ id, kind, title }: KbGraphNode) => ({ id, kind, title })), edges: edges.map(({ from, to, type }: KbGraph['edges'][0]) => ({ from, to, type: String(type ?? '') })) };
}

export const KB_INBOX = 'kb/inbox.json';
export const KB_INBOX_REQUEST = 'kb/inbox-request.json';

/** 인박스 메모 하나에 대한 AI 제안 */
export interface InboxSuggestion {
  path: string;
  /** 제안할 때 본 메모의 blob sha (메모가 바뀌었으면 쓰지 않는다) */
  sha: string;
  title: string;
  folder: string;
  type?: string;
  tags: string[];
  links: string[];
  reason: string;
}
/** kb/inbox.json (my-notes의 인박스 제안 작업이 만든다) */
export interface InboxAi {
  sha: string;
  suggestions: InboxSuggestion[];
  status: { request: string; error: string; remaining: number };
}
/** 앱에서 보낸 제안 요청. at은 ISO 시각이고 요청의 이름을 겸한다 */
export interface InboxRequest {
  at: string;
  sent: boolean;
}

export function parseInbox(text: string, sha: string): InboxAi {
  const v = JSON.parse(text);
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && !!y) : []);
  const suggestions = (Array.isArray(v?.suggestions) ? v.suggestions : [])
    .filter((s: InboxSuggestion) => s && str(s.path) && str(s.sha) && str(s.title))
    .map((s: InboxSuggestion) => ({
      path: s.path, sha: s.sha, title: s.title, folder: str(s.folder), type: str(s.type) || undefined, tags: strs(s.tags), links: strs(s.links), reason: str(s.reason),
    }));
  return { sha, suggestions, status: { request: str(v?.status?.request), error: str(v?.status?.error), remaining: Number(v?.status?.remaining) || 0 } };
}

export interface KbState {
  sha: string;
  cards: AiCard[];
}

/** kb/notes.jsonl 해석. 깨진 줄은 건너뛴다 */
export function parseJsonl(text: string): AiCard[] {
  const out: AiCard[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const v = JSON.parse(t);
      if (v && typeof v.path === 'string') out.push(v as AiCard);
    } catch {
      /* 건너뜀 */
    }
  }
  return out;
}

/** 아직 안 올린 첨부를 노트와 같은 커밋에 넣는다 (원격에 이미 있으면 올린 것으로 표시만) */
export async function pendingAttachments(storage: StorageAdapter, others: Map<string, string>): Promise<ExtraChanges | null> {
  const files = (await storage.listFiles()).filter((f) => !f.uploaded);
  if (!files.length) return null;
  const changes = [];
  for (const f of files) {
    if (others.has(f.path)) continue;
    changes.push({ path: f.path, bytes: new Uint8Array(await f.data.arrayBuffer()) });
  }
  return {
    changes,
    onCommitted: async () => {
      for (const f of files) await storage.putFile({ ...f, uploaded: true });
    },
  };
}

/** 첨부와 AI 제안 요청을 노트와 같은 커밋에 넣는다 (요청을 받은 쪽에서 메모가 이미 보이게) */
export async function pendingExtras(storage: StorageAdapter, others: Map<string, string>): Promise<ExtraChanges | null> {
  const files = await pendingAttachments(storage, others);
  const req = await storage.getSetting<InboxRequest>('inboxRequest');
  if (!req || req.sent) return files;
  return {
    changes: [...(files?.changes ?? []), { path: KB_INBOX_REQUEST, content: JSON.stringify({ at: req.at }) + '\n' }],
    onCommitted: async () => {
      await files?.onCommitted();
      const cur = await storage.getSetting<InboxRequest>('inboxRequest');
      // 올리는 사이에 다시 눌렀으면 새 요청은 다음에 보낸다
      if (cur?.at === req.at) await storage.setSetting<InboxRequest>('inboxRequest', { ...req, sent: true });
    },
  };
}

/**
 * 노트 동기화 뒤에 실행:
 * 1) 아직 안 올린 첨부 파일 올리기
 * 2) kb/notes.jsonl 이 바뀌었으면 내려받기 (앱은 읽기만 한다)
 */
export async function syncExtras(storage: StorageAdapter, remote: ExtraRemote, opts: { upload?: boolean } = {}) {
  const errors: { path: string; message: string }[] = [];
  let uploaded = 0;
  for (const f of opts.upload === false ? [] : await storage.listFiles()) {
    if (f.uploaded) continue;
    try {
      if (!remote.others.has(f.path)) {
        await remote.writeFile(f.path, new Uint8Array(await f.data.arrayBuffer()));
      }
      await storage.putFile({ ...f, uploaded: true });
      uploaded++;
    } catch (e) {
      errors.push({ path: f.path, message: e instanceof Error ? e.message : String(e) });
    }
  }

  let kbChanged = false;
  const sha = remote.others.get(KB_CARDS);
  const cur = await storage.getSetting<KbState>('kb');
  if (sha && sha !== cur?.sha) {
    try {
      const text = new TextDecoder().decode(await remote.readRaw(KB_CARDS));
      await storage.setSetting<KbState>('kb', { sha, cards: parseJsonl(text) });
      kbChanged = true;
    } catch (e) {
      errors.push({ path: KB_CARDS, message: e instanceof Error ? e.message : String(e) });
    }
  } else if (!sha && cur) {
    await storage.setSetting('kb', null);
    kbChanged = true;
  }
  // kb/graph.json
  const gsha = remote.others.get(KB_GRAPH);
  const gcur = await storage.getSetting<KbGraph>('kbGraph');
  if (gsha && gsha !== gcur?.sha) {
    try {
      const text = new TextDecoder().decode(await remote.readRaw(KB_GRAPH));
      await storage.setSetting<KbGraph>('kbGraph', parseKbGraph(text, gsha));
      kbChanged = true;
    } catch (e) {
      errors.push({ path: KB_GRAPH, message: e instanceof Error ? e.message : String(e) });
    }
  } else if (!gsha && gcur) {
    await storage.setSetting('kbGraph', null);
    kbChanged = true;
  }
  // kb/inbox.json
  const isha = remote.others.get(KB_INBOX);
  const icur = await storage.getSetting<InboxAi>('inboxAi');
  if (isha && isha !== icur?.sha) {
    try {
      const text = new TextDecoder().decode(await remote.readRaw(KB_INBOX));
      await storage.setSetting<InboxAi>('inboxAi', parseInbox(text, isha));
      kbChanged = true;
    } catch (e) {
      errors.push({ path: KB_INBOX, message: e instanceof Error ? e.message : String(e) });
    }
  } else if (!isha && icur) {
    await storage.setSetting('inboxAi', null);
    kbChanged = true;
  }
  return { uploaded, kbChanged, errors };
}

/** 첨부 파일 이름: attachments/20261221-153012-k3f9.png */
export function attachmentPath(file: { name?: string; type?: string }, d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(file.name ?? '')?.[1];
  const fromType = /^image\/([a-z0-9.+-]+)$/i.exec(file.type ?? '')?.[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg');
  const ext = (fromName ?? fromType ?? 'png').toLowerCase();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `attachments/${stamp}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
}
