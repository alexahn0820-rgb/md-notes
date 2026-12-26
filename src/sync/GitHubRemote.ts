import type { GitHubSettings } from '../types';
import { StaleError, type RemoteChange, type RemoteRepo } from './SyncAdapter';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

function b64encode(str: string): string {
  return b64bytes(new TextEncoder().encode(str));
}

function b64bytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64decode(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

/** git이 파일 내용으로 계산하는 sha (blob) */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 이보다 큰 노트는 트리 요청에 직접 넣지 않고 먼저 따로 올린다 */
const INLINE_MAX = 200_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GitHub REST API로 저장소의 .md 파일을 읽고 쓴다. 토큰은 요청 헤더에만 쓰고 기록하지 않는다 */
/** 노트 한 개의 GitHub 기록 */
export interface Revision {
  sha: string;
  date: string;
  message: string;
}

/** 점(.)으로 시작하는 폴더(.github, .claude 등)는 노트가 아니다 */
const isHidden = (p: string) => p.split('/').some((s) => s.startsWith('.'));

export class GitHubRemote implements RemoteRepo {
  private branch: string | undefined;
  private empty = false;
  /** list() 때 본 브랜치 끝 커밋과 그 트리. commit()은 여기에 이어서만 올린다 */
  private head: { commit: string; tree: string } | undefined;
  /** list() 때 함께 받은 .md 아닌 파일 (첨부, kb/) 경로 → sha */
  others = new Map<string, string>();

  constructor(private cfg: GitHubSettings) {
    this.branch = cfg.branch.trim() || undefined;
  }

  private async req(method: string, url: string, body?: unknown) {
    let res: Response;
    try {
      res = await fetch(API + url, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${this.cfg.token.trim()}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GitHubError('네트워크에 연결할 수 없습니다', 0);
    }
    return res;
  }

  private async fail(res: Response, what: string): Promise<never> {
    let detail = '';
    try {
      detail = (await res.json()).message ?? '';
    } catch {
      /* ignore */
    }
    const msg =
      res.status === 401
        ? '토큰이 올바르지 않거나 만료되었습니다'
        : res.status === 403
          ? `권한이 없습니다 (토큰의 Contents 읽기·쓰기 권한 확인)`
          : res.status === 404
            ? `${what}: 저장소나 브랜치를 찾을 수 없습니다`
            : `${what} 실패 (${res.status}) ${detail}`;
    throw new GitHubError(msg, res.status);
  }

  private repoUrl() {
    return `/repos/${encodeURIComponent(this.cfg.owner.trim())}/${encodeURIComponent(this.cfg.repo.trim())}`;
  }

  async list(): Promise<Map<string, string>> {
    await this.ensureBranch();
    const out = new Map<string, string>();
    this.others.clear();
    this.head = undefined;

    const refRes = await this.req('GET', `${this.repoUrl()}/git/ref/heads/${encodePath(this.branch!)}`);
    if (refRes.status === 409) {
      // 빈 저장소
      this.empty = true;
      return out;
    }
    if (!refRes.ok) await this.fail(refRes, '브랜치 확인');
    const commit = (await refRes.json()).object.sha as string;

    const res = await this.req('GET', `${this.repoUrl()}/git/trees/${commit}?recursive=1`);
    if (!res.ok) await this.fail(res, '파일 목록');
    const data = await res.json();
    if (data.truncated) throw new GitHubError('저장소 파일이 너무 많아 목록이 잘렸습니다', 0);
    this.empty = false;
    this.head = { commit, tree: data.sha as string };
    for (const item of data.tree as { path: string; type: string; sha: string }[]) {
      if (item.type !== 'blob' || isHidden(item.path)) continue;
      if (item.path.toLowerCase().endsWith('.md')) out.set(item.path, item.sha);
      else this.others.set(item.path, item.sha);
    }
    return out;
  }

  /**
   * 변경 전체를 커밋 하나로 올린다.
   * list() 때 본 커밋에 이어 붙이고, 그 사이 다른 기기가 올렸으면(fast-forward 불가) 아무것도 바꾸지 않고 StaleError.
   */
  async commit(changes: RemoteChange[], message: string): Promise<Map<string, string>> {
    const shas = new Map<string, string>();
    if (!changes.length) return shas;
    if (this.empty || !this.head) {
      // 빈 저장소에는 트리를 만들 수 없어서 하나씩 올린다 (처음 한 번만)
      if (!this.empty) throw new GitHubError('동기화 순서 오류: 목록을 먼저 확인해야 합니다', 0);
      for (const c of changes) {
        if (c.delete) continue;
        if (c.bytes) {
          await this.writeFile(c.path, c.bytes);
          shas.set(c.path, await gitBlobSha(c.bytes));
        } else shas.set(c.path, await this.write(c.path, c.content ?? ''));
      }
      return shas;
    }

    const tree: Record<string, unknown>[] = [];
    for (const c of changes) {
      if (c.delete) {
        tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      const bytes = c.bytes ?? new TextEncoder().encode(c.content ?? '');
      if (!c.bytes && bytes.length <= INLINE_MAX) {
        tree.push({ path: c.path, mode: '100644', type: 'blob', content: c.content ?? '' });
        shas.set(c.path, await gitBlobSha(bytes));
        continue;
      }
      const res = await this.req('POST', `${this.repoUrl()}/git/blobs`, { content: b64bytes(bytes), encoding: 'base64' });
      if (!res.ok) await this.fail(res, `업로드 ${c.path}`);
      const sha = (await res.json()).sha as string;
      tree.push({ path: c.path, mode: '100644', type: 'blob', sha });
      shas.set(c.path, sha);
    }

    const treeRes = await this.req('POST', `${this.repoUrl()}/git/trees`, { base_tree: this.head.tree, tree });
    if (!treeRes.ok) await this.fail(treeRes, '업로드 준비');
    const newTree = (await treeRes.json()).sha as string;

    const commitRes = await this.req('POST', `${this.repoUrl()}/git/commits`, {
      message,
      tree: newTree,
      parents: [this.head.commit],
    });
    if (!commitRes.ok) await this.fail(commitRes, '커밋 만들기');
    const newCommit = (await commitRes.json()).sha as string;

    const refRes = await this.req('PATCH', `${this.repoUrl()}/git/refs/heads/${encodePath(this.branch!)}`, {
      sha: newCommit,
      force: false,
    });
    if (refRes.status === 422 || refRes.status === 409) throw new StaleError();
    if (!refRes.ok) await this.fail(refRes, '커밋 올리기');
    this.head = { commit: newCommit, tree: newTree };
    return shas;
  }

  private async ensureBranch() {
    if (this.branch) return;
    const repoRes = await this.req('GET', this.repoUrl());
    if (!repoRes.ok) await this.fail(repoRes, '저장소 확인');
    const repo = await repoRes.json();
    this.branch = repo.default_branch as string;
  }

  /** 파일 원본 바이트 (첨부, kb/). ref를 주면 그 시점 버전 */
  async readRaw(path: string, ref?: string): Promise<ArrayBuffer> {
    await this.ensureBranch();
    const res = await fetch(`${API}${this.repoUrl()}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref ?? this.branch!)}`, {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${this.cfg.token.trim()}`,
        Accept: 'application/vnd.github.raw+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    }).catch(() => {
      throw new GitHubError('네트워크에 연결할 수 없습니다', 0);
    });
    if (!res.ok) await this.fail(res, `읽기 ${path}`);
    return res.arrayBuffer();
  }

  /** 첨부 파일 올리기. 이미 같은 경로가 있으면 그대로 둔다 (첨부는 이름이 겹치지 않게 만든다) */
  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    await this.ensureBranch();
    const body: Record<string, string> = { message: `Add ${path}`, content: b64bytes(bytes) };
    if (!this.empty && this.branch) body.branch = this.branch;
    const res = await this.withRetry(() => this.req('PUT', `${this.repoUrl()}/contents/${encodePath(path)}`, body));
    if (res.status === 422) return; // 이미 있음
    if (!res.ok) await this.fail(res, `업로드 ${path}`);
    this.empty = false;
  }

  /** 노트의 이전 버전 목록 (최근 30개) */
  async history(path: string): Promise<Revision[]> {
    await this.ensureBranch();
    const res = await this.req(
      'GET',
      `${this.repoUrl()}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(this.branch!)}&per_page=30`,
    );
    if (res.status === 409) return []; // 빈 저장소
    if (!res.ok) await this.fail(res, '기록 보기');
    const data = (await res.json()) as { sha: string; commit: { message: string; committer?: { date?: string }; author?: { date?: string } } }[];
    return data.map((c) => ({
      sha: c.sha,
      date: c.commit.committer?.date ?? c.commit.author?.date ?? '',
      message: c.commit.message.split('\n')[0],
    }));
  }

  /** 특정 시점의 노트 내용 */
  async readAt(path: string, ref: string): Promise<string> {
    return new TextDecoder().decode(await this.readRaw(path, ref));
  }

  async read(_path: string, sha: string): Promise<string> {
    const res = await this.req('GET', `${this.repoUrl()}/git/blobs/${sha}`);
    if (!res.ok) await this.fail(res, '파일 읽기');
    const data = await res.json();
    return b64decode(data.content);
  }

  async write(path: string, content: string, prevSha?: string): Promise<string> {
    const body: Record<string, string> = {
      message: `${prevSha ? 'Update' : 'Add'} ${path}`,
      content: b64encode(content),
    };
    if (prevSha) body.sha = prevSha;
    if (!this.empty && this.branch) body.branch = this.branch;
    const res = await this.withRetry(() => this.req('PUT', `${this.repoUrl()}/contents/${encodePath(path)}`, body));
    if (!res.ok) await this.fail(res, `업로드 ${path}`);
    this.empty = false;
    const data = await res.json();
    return data.content.sha as string;
  }

  async remove(path: string, sha: string): Promise<void> {
    const body: Record<string, string> = { message: `Delete ${path}`, sha };
    if (this.branch) body.branch = this.branch;
    const res = await this.withRetry(() => this.req('DELETE', `${this.repoUrl()}/contents/${encodePath(path)}`, body));
    if (res.status === 404) return; // 이미 없음
    if (!res.ok) await this.fail(res, `삭제 ${path}`);
  }

  /** 짧은 시간에 커밋이 몰리면 GitHub가 409를 돌려줄 때가 있어 잠시 후 다시 시도한다 */
  private async withRetry(fn: () => Promise<Response>) {
    let res = await fn();
    for (let i = 1; i <= 3 && res.status === 409; i++) {
      await sleep(800 * i);
      res = await fn();
    }
    return res;
  }
}
