import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/storage/MemoryStorage';
import { SyncEngine, type SyncEngineOptions } from '../src/sync/SyncEngine';
import { FakeBatchRemote, FakeRemote } from './FakeRemote';

const NOW = new Date(2026, 11, 15, 15, 30);

let remote: FakeRemote;
let pc: MemoryStorage;
let phone: MemoryStorage;
const engine = (s: MemoryStorage, skip?: (p: string) => boolean) =>
  new SyncEngine(s, remote, { now: () => NOW, shouldSkip: skip });
const put = (s: MemoryStorage, path: string, content: string) => s.putNote({ path, content, updatedAt: Date.now() });
const content = async (s: MemoryStorage, path: string) => (await s.getNote(path))?.content;

/** 사용자가 노트를 삭제할 때 앱이 하는 일과 같다 */
async function userDelete(s: MemoryStorage, path: string) {
  const n = (await s.getNote(path))!;
  if (await s.getBase(path)) await s.putNote({ ...n, deleted: true, updatedAt: Date.now() });
  else await s.removeNote(path);
}

beforeEach(() => {
  remote = new FakeRemote();
  pc = new MemoryStorage();
  phone = new MemoryStorage();
});

describe('동기화', () => {
  it('PC에서 쓴 노트를 휴대폰에서 고치면 다시 PC에 보인다 (성공 기준)', async () => {
    await put(pc, '회의록.md', '# 회의\n안건 1');
    await engine(pc).sync();
    await engine(phone).sync();
    expect(await content(phone, '회의록.md')).toBe('# 회의\n안건 1');

    await put(phone, '회의록.md', '# 회의\n안건 1\n휴대폰에서 추가');
    await engine(phone).sync();
    await engine(pc).sync();
    expect(await content(pc, '회의록.md')).toBe('# 회의\n안건 1\n휴대폰에서 추가');
  });

  it('변경이 없으면 아무 것도 하지 않는다', async () => {
    await put(pc, 'a.md', 'A');
    await engine(pc).sync();
    const r = await engine(pc).sync();
    expect(r.uploaded.length + r.downloaded.length + r.conflicts.length).toBe(0);
  });

  it('양쪽 모두 수정하면 덮어쓰지 않고 충돌 사본을 만든다', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    await engine(phone).sync();

    await put(phone, 'a.md', '휴대폰 수정');
    await engine(phone).sync();
    await put(pc, 'a.md', 'PC 수정');
    const r = await engine(pc).sync();

    const copy = 'a (충돌 2026-12-15 1530).md';
    expect(r.conflicts).toEqual([copy]);
    expect(await content(pc, 'a.md')).toBe('휴대폰 수정');
    expect(await content(pc, copy)).toBe('PC 수정');
    expect(remote.get(copy)).toBe('PC 수정');
    expect(remote.get('a.md')).toBe('휴대폰 수정');

    await engine(phone).sync();
    expect(await content(phone, copy)).toBe('PC 수정');
  });

  it('처음 동기화할 때 같은 이름, 다른 내용이면 충돌 사본을 만든다', async () => {
    remote.set('a.md', '원격');
    await put(pc, 'a.md', '로컬');
    const r = await engine(pc).sync();
    expect(r.conflicts).toHaveLength(1);
    expect(await content(pc, 'a.md')).toBe('원격');
    expect(await content(pc, r.conflicts[0])).toBe('로컬');
  });

  it('처음 동기화할 때 같은 이름, 같은 내용이면 그대로 둔다', async () => {
    remote.set('a.md', '같음');
    await put(pc, 'a.md', '같음');
    const r = await engine(pc).sync();
    expect(r.conflicts).toHaveLength(0);
    expect(r.uploaded).toHaveLength(0);
  });

  it('한쪽 삭제 + 한쪽 수정이면 수정본을 살린다 (로컬 삭제, 원격 수정)', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    await engine(phone).sync();

    await put(phone, 'a.md', '휴대폰 수정');
    await engine(phone).sync();
    await userDelete(pc, 'a.md');
    await engine(pc).sync();

    expect(remote.get('a.md')).toBe('휴대폰 수정');
    const n = await pc.getNote('a.md');
    expect(n?.deleted).toBeFalsy();
    expect(n?.content).toBe('휴대폰 수정');
  });

  it('한쪽 삭제 + 한쪽 수정이면 수정본을 살린다 (원격 삭제, 로컬 수정)', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    await engine(phone).sync();

    await userDelete(phone, 'a.md');
    await engine(phone).sync();
    expect(remote.get('a.md')).toBeUndefined();

    await put(pc, 'a.md', 'PC 수정');
    await engine(pc).sync();
    expect(remote.get('a.md')).toBe('PC 수정');
    expect(await content(pc, 'a.md')).toBe('PC 수정');
  });

  it('수정 없는 삭제는 다른 기기에도 반영된다', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    await engine(phone).sync();
    await userDelete(phone, 'a.md');
    await engine(phone).sync();
    await engine(pc).sync();
    expect(await pc.getNote('a.md')).toBeUndefined();
    expect(await phone.getNote('a.md')).toBeUndefined();
  });

  it('양쪽 모두 삭제하면 기록만 정리한다', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    await engine(phone).sync();
    await userDelete(phone, 'a.md');
    await engine(phone).sync();
    await userDelete(pc, 'a.md');
    const r = await engine(pc).sync();
    expect(r.errors).toHaveLength(0);
    expect(await pc.getNote('a.md')).toBeUndefined();
    expect(await pc.getBase('a.md')).toBeUndefined();
  });

  it('오프라인에서 수정한 내용은 보관했다가 연결되면 올린다', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    remote.offline = true;
    await put(pc, 'a.md', '오프라인 수정');
    await expect(engine(pc).sync()).rejects.toThrow();
    expect(await content(pc, 'a.md')).toBe('오프라인 수정');

    remote.offline = false;
    await engine(pc).sync();
    expect(remote.get('a.md')).toBe('오프라인 수정');
  });

  it('업로드가 실패해도 로컬 노트는 남고 다음에 다시 올린다', async () => {
    remote.failWrites = true;
    await put(pc, 'a.md', 'A');
    const r = await engine(pc).sync();
    expect(r.errors).toHaveLength(1);
    expect(await content(pc, 'a.md')).toBe('A');
    remote.failWrites = false;
    await engine(pc).sync();
    expect(remote.get('a.md')).toBe('A');
  });

  it('편집 중인 노트는 건너뛴다', async () => {
    await put(pc, 'a.md', '원본');
    await engine(pc).sync();
    remote.set('a.md', '원격 수정');
    await engine(pc, (p) => p === 'a.md').sync();
    expect(await content(pc, 'a.md')).toBe('원본');
  });

  it('한글 경로의 NFD/NFC 차이를 같은 파일로 본다', async () => {
    const nfd = '한글.md'.normalize('NFD');
    remote.set(nfd, '내용');
    await engine(pc).sync();
    expect(await content(pc, '한글.md')).toBe('내용');
  });

  it('로컬 데이터가 지워져도 원격 노트를 지우지 않는다', async () => {
    await put(pc, 'a.md', 'A');
    await engine(pc).sync();
    await pc.removeNote('a.md'); // base만 남은 비정상 상태
    await engine(pc).sync();
    expect(remote.get('a.md')).toBe('A');
    expect(await content(pc, 'a.md')).toBe('A');
  });

  it('여러 번 왕복해도 노트가 유실되지 않는다', async () => {
    const append = async (s: MemoryStorage, path: string, line: string) =>
      put(s, path, ((await content(s, path)) ?? '') + line + '\n');
    for (let i = 0; i < 5; i++) {
      await put(pc, `pc${i}.md`, `pc ${i}`);
      await put(phone, `phone${i}.md`, `phone ${i}`);
      await append(pc, 'shared.md', `pc edit ${i}`);
      await append(phone, 'shared.md', `phone edit ${i}`);
      await engine(pc).sync();
      await engine(phone).sync();
      await engine(pc).sync();
    }
    await engine(phone).sync();
    for (const s of [pc, phone]) {
      const all = (await s.listNotes()).map((n) => n.content).join('\n');
      for (let i = 0; i < 5; i++) {
        for (const c of [`pc ${i}`, `phone ${i}`, `pc edit ${i}`, `phone edit ${i}`]) expect(all).toContain(c);
      }
    }
    expect(await pc.listNotes()).toHaveLength((await phone.listNotes()).length);
  });
});

describe('자동 병합', () => {
  it('양쪽이 서로 다른 줄을 고치면 둘 다 반영한다', async () => {
    await put(pc, 'a.md', '제목\n첫째\n둘째\n셋째');
    await engine(pc).sync();
    await engine(phone).sync();
    await put(pc, 'a.md', '제목\n첫째 PC\n둘째\n셋째');
    await put(phone, 'a.md', '제목\n첫째\n둘째\n셋째 폰');
    await engine(pc).sync();
    const r = await engine(phone).sync();
    expect(r.merged).toEqual(['a.md']);
    expect(r.conflicts).toEqual([]);
    expect(await content(phone, 'a.md')).toBe('제목\n첫째 PC\n둘째\n셋째 폰');
    expect(remote.get('a.md')).toBe('제목\n첫째 PC\n둘째\n셋째 폰');
    await engine(pc).sync();
    expect(await content(pc, 'a.md')).toBe('제목\n첫째 PC\n둘째\n셋째 폰');
    expect((await pc.listNotes()).length).toBe(1);
  });

  it('같은 줄을 다르게 고치면 지금처럼 충돌 사본을 만든다', async () => {
    await put(pc, 'a.md', '한 줄');
    await engine(pc).sync();
    await engine(phone).sync();
    await put(pc, 'a.md', '한 줄 PC');
    await put(phone, 'a.md', '한 줄 폰');
    await engine(pc).sync();
    const r = await engine(phone).sync();
    expect(r.merged).toEqual([]);
    expect(r.conflicts).toHaveLength(1);
    expect(await content(phone, r.conflicts[0])).toBe('한 줄 폰');
    expect(await content(phone, 'a.md')).toBe('한 줄 PC');
  });

  it('병합 업로드가 실패해도 다음 동기화에서 다시 올린다', async () => {
    await put(pc, 'a.md', 'a\nb\nc');
    await engine(pc).sync();
    await engine(phone).sync();
    await put(pc, 'a.md', 'A\nb\nc');
    await engine(pc).sync();
    await put(phone, 'a.md', 'a\nb\nC');
    remote.failWrites = true;
    const r1 = await engine(phone).sync();
    expect(r1.errors.length).toBe(1);
    expect(await content(phone, 'a.md')).toBe('A\nb\nC');
    remote.failWrites = false;
    await engine(phone).sync();
    expect(remote.get('a.md')).toBe('A\nb\nC');
  });
});

describe('커밋 하나로 올리기', () => {
  let batch: FakeBatchRemote;
  const bEngine = (s: MemoryStorage, extra?: SyncEngineOptions['extra']) => new SyncEngine(s, batch, { now: () => NOW, extra });
  beforeEach(() => {
    batch = new FakeBatchRemote();
  });

  it('여러 노트 추가·수정·삭제를 커밋 하나로 올린다', async () => {
    await put(pc, 'a.md', '1');
    await put(pc, 'b.md', '2');
    await bEngine(pc).sync();
    expect(batch.commits).toHaveLength(1);
    await put(pc, 'a.md', '1 수정');
    await userDelete(pc, 'b.md');
    await put(pc, 'c.md', '3');
    const r = await bEngine(pc).sync();
    expect(batch.commits).toHaveLength(2);
    expect(batch.commits[1]).toMatch(/^MD 노트 동기화: 노트 2, 삭제 1/);
    expect(r.uploaded.sort()).toEqual(['a.md', 'c.md']);
    expect(r.deletedRemote).toEqual(['b.md']);
    expect([...batch.files.keys()].sort()).toEqual(['a.md', 'c.md']);
    // 다시 동기화해도 올릴 것이 없다
    await bEngine(pc).sync();
    expect(batch.commits).toHaveLength(2);
  });

  it('올리는 사이 다른 기기가 먼저 올리면 아무것도 덮어쓰지 않고 다시 하면 합쳐진다', async () => {
    await put(pc, 'a.md', 'x\nm\ny');
    await bEngine(pc).sync();
    await bEngine(phone).sync();
    await put(pc, 'a.md', 'x PC\nm\ny');
    batch.beforeCommit = () => batch.set('a.md', 'x\nm\ny 폰');
    const r = await bEngine(pc).sync();
    expect(r.stale).toBe(true);
    expect(batch.get('a.md')).toBe('x\nm\ny 폰');
    expect(await content(pc, 'a.md')).toBe('x PC\nm\ny');
    const r2 = await bEngine(pc).sync();
    expect(r2.merged).toEqual(['a.md']);
    expect(batch.get('a.md')).toBe('x PC\nm\ny 폰');
  });

  it('첨부도 같은 커밋에 넣고, 성공한 뒤에만 올린 것으로 표시한다', async () => {
    await put(pc, 'a.md', '![[attachments/p.png]]');
    let marked = 0;
    const extra = async () => ({ changes: [{ path: 'attachments/p.png', bytes: new Uint8Array([1, 2, 3]) }], onCommitted: async () => void marked++ });
    batch.failWrites = true;
    const r1 = await bEngine(pc, extra).sync();
    expect(marked).toBe(0);
    expect(r1.errors.map((e) => e.path).sort()).toEqual(['a.md', 'attachments/p.png']);
    batch.failWrites = false;
    await bEngine(pc, extra).sync();
    expect(marked).toBe(1);
    expect(batch.commits).toHaveLength(1);
    expect(batch.commits[0]).toMatch(/노트 1, 첨부 1/);
  });
});
