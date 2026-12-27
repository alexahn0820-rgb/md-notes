import type { Note, SyncBase } from '../types';
import type { StorageAdapter } from '../storage/StorageAdapter';
import { conflictPath, nfc } from '../lib/paths';
import { merge3 } from '../lib/merge';
import { StaleError, type RemoteChange, type RemoteRepo, type SyncAdapter, type SyncReport } from './SyncAdapter';

/** 노트와 함께 한 커밋에 올릴 다른 파일 (첨부) */
export interface ExtraChanges {
  changes: RemoteChange[];
  /** 커밋이 성공한 뒤 호출 */
  onCommitted: () => Promise<void>;
}

export interface SyncEngineOptions {
  /** 편집 중(저장 대기 중)인 노트는 이번 동기화에서 건너뛴다 */
  shouldSkip?: (path: string) => boolean;
  now?: () => Date;
  /** 원격이 commit()을 지원할 때, 같은 커밋에 넣을 첨부 */
  extra?: () => Promise<ExtraChanges | null>;
}

/** 올리기로 한 변경과, 올린 뒤에 할 일 */
interface Staged {
  change: RemoteChange;
  prevSha?: string;
  /** 올린 뒤 기록 갱신 (sha는 삭제면 없음) */
  done: (sha?: string) => Promise<void>;
}

/**
 * 3-way 동기화.
 * - 원격 목록을 먼저 확인하고, 노트마다 "마지막 동기화 시점(base)"과 비교해 어느 쪽이 바뀌었는지 판단한다.
 * - 양쪽이 서로 다른 줄을 고쳤으면 자동으로 합친다. 같은 줄을 다르게 고쳤으면 로컬 내용을 충돌 사본으로 남긴다.
 * - 어떤 경우에도 내용을 덮어써서 잃지 않는다. 한쪽 삭제 + 한쪽 수정이면 수정본을 살린다.
 * - 올릴 변경은 모아 두었다가 마지막에 한 번에 올린다 (GitHub에서는 커밋 하나).
 */
export class SyncEngine implements SyncAdapter {
  private staged: Staged[] = [];

  constructor(
    private storage: StorageAdapter,
    private remote: RemoteRepo,
    private opts: SyncEngineOptions = {},
  ) {}

  async sync(): Promise<SyncReport> {
    const report: SyncReport = {
      uploaded: [],
      downloaded: [],
      deletedLocal: [],
      deletedRemote: [],
      merged: [],
      conflicts: [],
      errors: [],
    };
    this.staged = [];
    // 1) 원격 변경부터 확인 (실패하면 아무것도 건드리지 않는다)
    const remoteRaw = await this.remote.list();
    const remote = new Map<string, string>();
    for (const [p, sha] of remoteRaw) remote.set(nfc(p), sha);
    const remotePathOf = new Map<string, string>();
    for (const p of remoteRaw.keys()) remotePathOf.set(nfc(p), p);

    const locals = new Map((await this.storage.listNotes(true)).map((n) => [n.path, n]));
    const bases = new Map((await this.storage.listBases()).map((b) => [b.path, b]));
    const known = new Set<string>([...remote.keys(), ...locals.keys(), ...bases.keys()]);

    for (const path of [...known].sort()) {
      if (this.opts.shouldSkip?.(path)) continue;
      try {
        await this.syncOne(path, locals.get(path), bases.get(path), remote.get(path), known, report, remotePathOf.get(path) ?? path);
      } catch (e) {
        report.errors.push({ path, message: errMsg(e) });
      }
    }
    // 2) 모아 둔 변경 올리기
    await this.push(report);
    return report;
  }

  private stage(change: RemoteChange, prevSha: string | undefined, done: (sha?: string) => Promise<void>) {
    this.staged.push({ change, prevSha, done });
  }

  private async push(r: SyncReport) {
    const staged = this.staged;
    this.staged = [];
    const commit = this.remote.commit?.bind(this.remote);

    if (!commit) {
      // 파일 하나씩 올린다
      for (const s of staged) {
        try {
          let sha: string | undefined;
          if (s.change.delete) await this.remote.remove(s.change.path, s.prevSha!);
          else sha = await this.remote.write(s.change.path, s.change.content!, s.prevSha);
          await s.done(sha);
        } catch (e) {
          r.errors.push({ path: s.change.path, message: errMsg(e) });
        }
      }
      return;
    }

    let extra: ExtraChanges | null = null;
    try {
      extra = (await this.opts.extra?.()) ?? null;
    } catch (e) {
      r.errors.push({ path: '첨부', message: errMsg(e) });
    }
    const changes = [...staged.map((s) => s.change), ...(extra?.changes ?? [])];
    if (!changes.length) return;

    let shas: Map<string, string>;
    try {
      shas = await commit(changes, commitMessage(changes));
    } catch (e) {
      if (e instanceof StaleError) r.stale = true;
      for (const c of changes) r.errors.push({ path: c.path, message: errMsg(e) });
      return;
    }
    for (const s of staged) {
      try {
        await s.done(shas.get(s.change.path));
      } catch (e) {
        r.errors.push({ path: s.change.path, message: errMsg(e) });
      }
    }
    if (extra) {
      try {
        await extra.onCommitted();
      } catch (e) {
        r.errors.push({ path: '첨부', message: errMsg(e) });
      }
    }
  }

  private async syncOne(
    path: string,
    local: Note | undefined,
    base: SyncBase | undefined,
    remoteSha: string | undefined,
    known: Set<string>,
    r: SyncReport,
    remotePath: string,
  ) {
    const s = this.storage;

    // 로컬 기록이 사라졌는데 base만 남은 경우: base를 버리고 원격에서 다시 받는다 (원격 삭제 금지)
    if (!local && base) {
      await s.removeBase(path);
      base = undefined;
    }
    // 동기화된 적 없는 노트의 삭제 표시는 그냥 정리
    if (local?.deleted && !base) {
      await s.removeNote(path);
      local = undefined;
    }

    if (!base) {
      if (local && remoteSha) {
        // 양쪽에 처음 생긴 같은 이름의 노트
        const rc = await this.remote.read(remotePath, remoteSha);
        await this.resolveBoth(path, local, undefined, rc, remoteSha, remotePath, known, r);
      } else if (local) {
        this.upload(path, local.content, undefined, path, r);
      } else if (remoteSha) {
        const rc = await this.remote.read(remotePath, remoteSha);
        if (await this.writeLocalIfUnchanged(path, undefined, rc)) {
          await s.putBase({ path, sha: remoteSha, content: rc });
          r.downloaded.push(path);
        }
      }
      return;
    }

    // 여기부터 local, base 모두 있음
    const L = local!;
    const localChanged = !!L.deleted || L.content !== base.content;
    const remoteChanged = remoteSha !== base.sha;

    if (!localChanged && !remoteChanged) return;

    if (!localChanged) {
      if (remoteSha) {
        const rc = await this.remote.read(remotePath, remoteSha);
        if (await this.writeLocalIfUnchanged(path, L, rc)) {
          await s.putBase({ path, sha: remoteSha, content: rc });
          r.downloaded.push(path);
        }
      } else {
        // 원격에서 삭제됨, 로컬은 그대로 → 로컬도 삭제
        if (await this.removeLocalIfUnchanged(path, L)) {
          await s.removeBase(path);
          r.deletedLocal.push(path);
        }
      }
      return;
    }

    if (!remoteChanged) {
      if (L.deleted) {
        this.stage({ path: remotePath, delete: true }, remoteSha, async () => {
          await s.removeNote(path);
          await s.removeBase(path);
          r.deletedRemote.push(path);
        });
      } else {
        this.upload(path, L.content, remoteSha, remotePath, r);
      }
      return;
    }

    // 양쪽 모두 변경
    if (L.deleted && !remoteSha) {
      await s.removeNote(path);
      await s.removeBase(path);
      return;
    }
    if (L.deleted && remoteSha) {
      // 로컬 삭제 + 원격 수정 → 수정본을 살린다
      const rc = await this.remote.read(remotePath, remoteSha);
      if (await this.writeLocalIfUnchanged(path, L, rc)) {
        await s.putBase({ path, sha: remoteSha, content: rc });
        r.downloaded.push(path);
      }
      return;
    }
    if (!remoteSha) {
      // 로컬 수정 + 원격 삭제 → 수정본을 다시 올린다
      this.upload(path, L.content, undefined, path, r);
      return;
    }
    const rc = await this.remote.read(remotePath, remoteSha);
    await this.resolveBoth(path, L, base.content, rc, remoteSha, remotePath, known, r);
  }

  /** 올리기 예약. 올라가면 base를 올린 내용으로 */
  private upload(path: string, content: string, prevSha: string | undefined, remotePath: string, r: SyncReport) {
    this.stage({ path: remotePath, content }, prevSha, async (sha) => {
      await this.storage.putBase({ path, sha: sha!, content });
      r.uploaded.push(path);
    });
  }

  /**
   * 양쪽 내용이 다를 때:
   * 1) base가 있으면 줄 단위로 합쳐 본다. 겹치지 않으면 합친 내용을 양쪽에 반영한다.
   * 2) 못 합치면 로컬 내용은 충돌 사본으로 올리고, 원래 경로에는 원격 내용을 받는다.
   */
  private async resolveBoth(
    path: string,
    local: Note,
    baseContent: string | undefined,
    remoteContent: string,
    remoteSha: string,
    remotePath: string,
    known: Set<string>,
    r: SyncReport,
  ) {
    const s = this.storage;
    if (local.content === remoteContent) {
      await s.putBase({ path, sha: remoteSha, content: remoteContent });
      return;
    }
    const merged = baseContent === undefined ? null : merge3(baseContent, local.content, remoteContent);
    if (merged !== null) {
      // 합친 내용을 먼저 로컬에 쓴다 (그 사이 편집했으면 다음 동기화로 미룬다)
      if (!(await this.writeLocalIfUnchanged(path, local, merged))) return;
      if (merged === remoteContent) {
        await s.putBase({ path, sha: remoteSha, content: remoteContent });
        r.downloaded.push(path);
        return;
      }
      // 원격 sha 기준으로 base를 맞춰 두고 합친 내용을 올린다 (업로드가 실패해도 다음에 다시 합친다)
      await s.putBase({ path, sha: remoteSha, content: remoteContent });
      r.merged.push(path);
      this.stage({ path: remotePath, content: merged }, remoteSha, async (sha) => {
        await s.putBase({ path, sha: sha!, content: merged });
      });
      return;
    }

    const now = this.opts.now?.() ?? new Date();
    const copy = conflictPath(path, now, (p) => known.has(p));
    known.add(copy);
    // 사본을 먼저 로컬에 저장한 뒤 올린다 (업로드가 실패해도 로컬에 남음 → 다음에 업로드)
    await s.putNote({ path: copy, content: local.content, updatedAt: now.getTime() });
    r.conflicts.push(copy);
    this.stage({ path: copy, content: local.content }, undefined, async (sha) => {
      await s.putBase({ path: copy, sha: sha!, content: local.content });
    });

    if (await this.writeLocalIfUnchanged(path, local, remoteContent)) {
      await s.putBase({ path, sha: remoteSha, content: remoteContent });
      r.downloaded.push(path);
    }
  }

  /** 동기화를 시작할 때 읽은 상태(expected)에서 바뀌지 않았을 때만 로컬을 쓴다 */
  private async writeLocalIfUnchanged(path: string, expected: Note | undefined, content: string) {
    if (this.opts.shouldSkip?.(path)) return false;
    const cur = await this.storage.getNote(path);
    if (!sameNote(cur, expected)) return false;
    if (cur && !cur.deleted && cur.content === content) return true;
    await this.storage.putNote({ path, content, updatedAt: Date.now() });
    return true;
  }

  private async removeLocalIfUnchanged(path: string, expected: Note) {
    if (this.opts.shouldSkip?.(path)) return false;
    const cur = await this.storage.getNote(path);
    if (!sameNote(cur, expected)) return false;
    await this.storage.removeNote(path);
    return true;
  }
}

function sameNote(a: Note | undefined, b: Note | undefined) {
  if (!a || !b) return a === b;
  return a.content === b.content && !!a.deleted === !!b.deleted;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "MD 노트 동기화: 노트 3, 삭제 1, 첨부 1" + 파일 목록 */
export function commitMessage(changes: RemoteChange[]): string {
  const del = changes.filter((c) => c.delete).length;
  const att = changes.filter((c) => c.bytes).length;
  const ask = changes.filter((c) => c.path.startsWith('kb/')).length;
  const md = changes.length - del - att - ask;
  const parts = [md && `노트 ${md}`, del && `삭제 ${del}`, att && `첨부 ${att}`, ask && 'AI 제안 요청'].filter(Boolean);
  const list = changes
    .slice(0, 50)
    .map((c) => `${c.delete ? '-' : '+'} ${c.path}`)
    .join('\n');
  const more = changes.length > 50 ? `\n… 외 ${changes.length - 50}개` : '';
  return `MD 노트 동기화: ${parts.join(', ')}\n\n${list}${more}`;
}
