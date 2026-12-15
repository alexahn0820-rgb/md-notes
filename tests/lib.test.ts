import { describe, expect, it } from 'vitest';
import { extractLinks, findBacklinks, resolveLink } from '../src/lib/links';
import { searchNotes } from '../src/lib/search';
import { toNotePath } from '../src/lib/paths';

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
