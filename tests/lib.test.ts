import { describe, expect, it } from 'vitest';
import { extractLinks, findBacklinks, resolveLink } from '../src/lib/links';
import { searchNotes } from '../src/lib/search';
import { quickMemoPath, toNotePath } from '../src/lib/paths';
import { displayDate, localIso, splitFrontmatter, withCreated } from '../src/lib/frontmatter';
import { previewLine } from '../src/lib/search';
import { strToU8, zipSync } from 'fflate';
import { buildZip } from '../src/lib/exportZip';
import { planZipImport } from '../src/lib/importZip';

const note = (path: string, content: string) => ({ path, content, updatedAt: 0 });

describe('링크', () => {
  it('[[대상#제목|별칭]]에서 대상을 꺼낸다', () => {
    expect(extractLinks('a [[회의록]] b [[폴더/노트#요약|별칭]]')).toEqual(['회의록', '폴더/노트']);
  });
  it('제목 또는 전체 경로로 찾는다', () => {
    const paths = ['일기/회의록.md', '회의록.md', 'x/y.md'];
    expect(resolveLink('회의록', paths)).toBe('회의록.md');
    expect(resolveLink('일기/회의록', paths)).toBe('일기/회의록.md');
    expect(resolveLink('y', paths)).toBe('x/y.md');
    expect(resolveLink('없음', paths)).toBeUndefined();
  });
  it('백링크를 찾는다', () => {
    const notes = [note('a.md', '[[b]]'), note('b.md', ''), note('c.md', '[[B|비]]')];
    expect(findBacklinks('b.md', notes).map((n) => n.path)).toEqual(['a.md', 'c.md']);
  });
});

describe('검색', () => {
  it('한글 검색, 여러 단어, 제목 우선', () => {
    const notes = [note('일기.md', '오늘은 회의가 있었다'), note('회의.md', '내용'), note('x.md', 'nothing')];
    expect(searchNotes(notes, '회의').map((h) => h.note.path)).toEqual(['회의.md', '일기.md']);
    expect(searchNotes(notes, '오늘 회의').map((h) => h.note.path)).toEqual(['일기.md']);
  });
});

describe('경로', () => {
  it('입력을 안전한 경로로 바꾼다', () => {
    expect(toNotePath(' 폴더 / 제목 ')).toBe('폴더/제목.md');
    expect(toNotePath('a:b?')).toBe('ab.md');
    expect(toNotePath('  ')).toBeNull();
    expect(toNotePath('.git/x')).toBeNull();
  });
});

describe('zip 불러오기', () => {
  const zipOf = (files: Record<string, string>) =>
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

  it('내보낸 zip을 그대로 다시 불러온다 (한글 경로, 폴더 포함)', () => {
    const notes = [note('회의록.md', '# 회의\n\n내용'), note('일기/2026-12-19.md', '오늘 [[회의록]]')];
    const plan = planZipImport(buildZip(notes), new Map());
    expect(plan.notes).toEqual(notes.map(({ path, content }) => ({ path, content })).sort((a, b) => a.path.localeCompare(b.path)));
    expect(plan).toMatchObject({ renamed: 0, duplicates: 0, skipped: 0 });
  });

  it('이름이 겹치면 덮어쓰지 않고 "(가져옴)"을 붙이고, 내용이 같으면 건너뛴다', () => {
    const existing = new Map([
      ['a.md', '기존'],
      ['a (가져옴).md', '예전에 가져온 것'],
      ['b.md', '같음'],
    ]);
    const plan = planZipImport(zipOf({ 'a.md': '새 내용', 'b.md': '같음', 'c.md': 'c' }), existing);
    expect(plan.notes).toEqual([
      { path: 'a (가져옴) 2.md', content: '새 내용' },
      { path: 'c.md', content: 'c' },
    ]);
    expect(plan).toMatchObject({ renamed: 1, duplicates: 1, skipped: 0 });
  });

  it('.md가 아닌 파일, 숨김 파일, __MACOSX는 건너뛰고 BOM과 CRLF를 정리한다', () => {
    const plan = planZipImport(
      zipOf({
        'notes/x.md': '\uFEFF첫 줄\r\n둘째 줄',
        'image.png': 'png',
        '.obsidian/app.md': '{}',
        '__MACOSX/notes/._x.md': '',
      }),
      new Map(),
    );
    expect(plan.notes).toEqual([{ path: 'notes/x.md', content: '첫 줄\n둘째 줄' }]);
    expect(plan.skipped).toBe(3);
  });

  it('UTF-8 표시가 없는 옛 Windows 한글(CP949) 파일 이름도 읽는다', () => {
    // "가.md" 를 CP949로: 가 = B0 A1
    const name = new Uint8Array([0xb0, 0xa1, 0x2e, 0x6d, 0x64]);
    // 같은 길이의 ASCII 이름 "XXXXX"로 만든 뒤 이름 바이트만 바꿔 넣는다
    const zip = zipSync({ 'XXXXX': strToU8('내용') });
    const bytes = Uint8Array.from(zip);
    const marker = strToU8('XXXXX');
    for (let i = 0; i <= bytes.length - marker.length; i++) {
      if (marker.every((b, j) => bytes[i + j] === b)) bytes.set(name, i);
    }
    expect(planZipImport(bytes, new Map()).notes).toEqual([{ path: '가.md', content: '내용' }]);
  });
});

describe('작성일과 빠른 메모', () => {
  const d = new Date(2026, 11, 20, 15, 30, 5);

  it('새 노트 앞에 작성일 속성을 붙이고 다시 읽는다', () => {
    const content = withCreated('# 회의\n\n내용', d);
    expect(content.startsWith(`---\ncreated: ${localIso(d)}\n---\n\n`)).toBe(true);
    const { meta, body } = splitFrontmatter(content);
    expect(meta.created).toBe(localIso(d));
    expect(body).toBe('# 회의\n\n내용');
    expect(displayDate(meta.created)).toBe('2026-12-20 15:30');
  });

  it('기기 시간대가 붙은 ISO 형식으로 기록한다', () => {
    expect(localIso(d)).toMatch(/^2026-12-20T15:30:05[+-]\d{2}:\d{2}$/);
  });

  it('속성이 없거나 본문 중간의 --- 는 건드리지 않는다', () => {
    expect(splitFrontmatter('그냥 본문\n---\n아래')).toEqual({ meta: {}, body: '그냥 본문\n---\n아래' });
  });

  it('목록 미리보기와 검색은 속성 영역을 무시한다', () => {
    const n = note('a.md', withCreated('첫 줄입니다', d));
    expect(previewLine(n.content)).toBe('첫 줄입니다');
    expect(previewLine(withCreated('', d))).toBe('');
    expect(searchNotes([n], 'created')).toEqual([]);
    expect(searchNotes([n], '첫 줄').map((h) => h.snippet)).toEqual(['첫 줄입니다']);
  });

  it('빠른 메모는 inbox/날짜 시각.md, 겹치면 번호를 붙인다', () => {
    expect(quickMemoPath(d, () => false)).toBe('inbox/2026-12-20 1530.md');
    expect(quickMemoPath(d, (p) => p === 'inbox/2026-12-20 1530.md')).toBe('inbox/2026-12-20 1530 2.md');
  });
});
