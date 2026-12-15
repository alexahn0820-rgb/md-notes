import type { Note, SyncBase } from '../types';
import type { StorageAdapter } from '../storage/StorageAdapter';
import { conflictPath, nfc } from '../lib/paths';
import type { RemoteRepo, SyncAdapter, SyncReport } from './SyncAdapter';

export interface SyncEngineOptions {
  /** 편집 중(저장 대기 중)인 노트는 이번 동기화에서 건너뛴다 */
  shouldSkip?: (path: string) => boolean;
  now?: () => Date;
}

/**
 * 3-way 동기화.
 * - 원격 목록을 먼저 확인하고, 노트마다 "마지막 동기화 시점(base)"과 비교해 어느 쪽이 바뀌었는지 판단한다.
 * - 어떤 경우에도 내용을 덮어써서 잃지 않는다. 양쪽이 모두 바뀌면 로컬 내용을 충돌 사본으로 남긴다.
 * - 한쪽 삭제 + 한쪽 수정이면 수정본을 살린다.
 */
export class SyncEngine implements SyncAdapter {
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
      conflicts: [],
      errors: [],
    };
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
        report.errors.push({ path, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return report;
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
        await this.resolveBoth(path, local, rc, remoteSha, known, r);
      } else if (local) {
        const sha = await this.remote.write(path, local.content);
        await s.putBase({ path, sha, content: local.content });
        r.uploaded.push(path);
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
        await this.remote.remove(remotePath, remoteSha!);
        await s.removeNote(path);
        await s.removeBase(path);
        r.deletedRemote.push(path);
      } else {
        const sha = await this.remote.write(remotePath, L.content, remoteSha);
        await s.putBase({ path, sha, content: L.content });
        r.uploaded.push(path);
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
      const sha = await this.remote.write(path, L.content);
      await s.putBase({ path, sha, content: L.content });
      r.uploaded.push(path);
      return;
    }
    const rc = await this.remote.read(remotePath, remoteSha);
    await this.resolveBoth(path, L, rc, remoteSha, known, r);
  }

  /** 양쪽 내용이 다르면: 로컬 내용은 충돌 사본으로 올리고, 원래 경로에는 원격 내용을 받는다 */
  private async resolveBoth(
    path: string,
    local: Note,
    remoteContent: string,
    remoteSha: string,
    known: Set<string>,
    r: SyncReport,
  ) {
    const s = this.storage;
    if (local.content === remoteContent) {
      await s.putBase({ path, sha: remoteSha, content: remoteContent });
      return;
    }
    const now = this.opts.now?.() ?? new Date();
    const copy = conflictPath(path, now, (p) => known.has(p));
    known.add(copy);
    // 사본을 먼저 로컬에 저장한 뒤 올린다 (업로드가 실패해도 로컬에 남음 → 다음에 업로드)
    await s.putNote({ path: copy, content: local.content, updatedAt: now.getTime() });
    r.conflicts.push(copy);
    const copySha = await this.remote.write(copy, local.content);
    await s.putBase({ path: copy, sha: copySha, content: local.content });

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
