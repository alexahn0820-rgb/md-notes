import { StaleError, type RemoteRepo } from '../src/sync/SyncAdapter';

/** 메모리 속 가짜 GitHub 저장소 */
export class FakeRemote implements RemoteRepo {
  files = new Map<string, { sha: string; content: string }>();
  offline = false;
  failWrites = false;
  private n = 0;

  private check() {
    if (this.offline) throw new Error('offline');
  }
  /** 다른 기기에서 직접 바꾼 것처럼 */
  set(path: string, content: string) {
    this.files.set(path, { sha: `s${++this.n}`, content });
  }
  get(path: string) {
    return this.files.get(path)?.content;
  }
  async list() {
    this.check();
    return new Map([...this.files].map(([p, f]) => [p, f.sha]));
  }
  async read(path: string, sha: string) {
    this.check();
    const f = this.files.get(path);
    if (!f || f.sha !== sha) throw new Error('not found');
    return f.content;
  }
  async write(path: string, content: string, prevSha?: string) {
    this.check();
    if (this.failWrites) throw new Error('write failed');
    const cur = this.files.get(path);
    if (cur && cur.sha !== prevSha) throw new Error('sha mismatch');
    if (!cur && prevSha) throw new Error('missing');
    this.set(path, content);
    return this.files.get(path)!.sha;
  }
  async remove(path: string, sha: string) {
    this.check();
    const cur = this.files.get(path);
    if (!cur || cur.sha !== sha) throw new Error('sha mismatch');
    this.files.delete(path);
  }
}

/** 커밋 하나로 올리는 가짜 저장소 (GitHubRemote.commit과 같은 규칙) */
export class FakeBatchRemote extends FakeRemote {
  commits: string[] = [];
  /** 다음 commit 직전에 실행 (다른 기기가 끼어든 상황) */
  beforeCommit?: () => void;
  private listedVersion = -1;
  private version = 0;

  override set(path: string, content: string) {
    super.set(path, content);
    this.version++;
  }
  override async list() {
    const m = await super.list();
    this.listedVersion = this.version;
    return m;
  }
  async commit(changes: import('../src/sync/SyncAdapter').RemoteChange[], message: string) {
    if (this.offline) throw new Error('offline');
    this.beforeCommit?.();
    this.beforeCommit = undefined;
    if (this.failWrites) throw new Error('write failed');
    if (this.version !== this.listedVersion) throw new StaleError();
    const shas = new Map<string, string>();
    for (const c of changes) {
      if (c.delete) {
        this.files.delete(c.path);
        this.version++;
      } else {
        this.set(c.path, c.content ?? `<${c.bytes?.length} bytes>`);
        shas.set(c.path, this.files.get(c.path)!.sha);
      }
    }
    this.commits.push(message);
    this.listedVersion = this.version;
    return shas;
  }
}
