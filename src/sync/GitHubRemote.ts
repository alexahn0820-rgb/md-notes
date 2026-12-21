import type { GitHubSettings } from '../types';
import type { RemoteRepo } from './SyncAdapter';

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

    const res = await this.req('GET', `${this.repoUrl()}/git/trees/${encodeURIComponent(this.branch!)}?recursive=1`);
    const out = new Map<string, string>();
    if (res.status === 409) {
      // 빈 저장소
      this.empty = true;
      return out;
    }
    if (!res.ok) await this.fail(res, '파일 목록');
    const data = await res.json();
    if (data.truncated) throw new GitHubError('저장소 파일이 너무 많아 목록이 잘렸습니다', 0);
    this.others.clear();
    for (const item of data.tree as { path: string; type: string; sha: string }[]) {
      if (item.type !== 'blob' || isHidden(item.path)) continue;
      if (item.path.toLowerCase().endsWith('.md')) out.set(item.path, item.sha);
      else this.others.set(item.path, item.sha);
    }
    return out;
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
