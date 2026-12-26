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
