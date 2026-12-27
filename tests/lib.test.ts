import { describe, expect, it } from 'vitest';
import { extractLinks, findBacklinks, resolveLink } from '../src/lib/links';
import { searchNotes } from '../src/lib/search';
import { quickMemoPath, toNotePath } from '../src/lib/paths';
import { buildTree, canMoveFolder, collectFolders, leavesPrivate, planMoves, relinkMoved, toFolderPath } from '../src/lib/folders';
import { displayDate, localIso, newNoteContent, parseList, splitFrontmatter, updateFrontmatter, withCreated } from '../src/lib/frontmatter';
import { rewriteLinks } from '../src/lib/links';
import { makeResolver } from '../src/lib/cards';
import { findMentions, linkMentions } from '../src/lib/mentions';
import { extractTasks, toggleTaskLine, taskLabel } from '../src/lib/tasks';
import { extractHeadings, headingId } from '../src/lib/outline';
import { parseQuery, toChosung } from '../src/lib/search';
import { contentFromTemplate, dailyDate, dailyPath, listTemplates, mergeTemplateProps, shiftDays } from '../src/lib/templates';
import { renameTag, tagCounts } from '../src/lib/tags';
import { renderMarkdownRaw as renderMarkdown } from '../src/lib/markdown';
import { attachmentPath, parseInbox, parseJsonl, pendingExtras, syncExtras } from '../src/sync/extras';
import { MemoryStorage } from '../src/storage/MemoryStorage';
import { previewLine } from '../src/lib/search';
import { buildNoteCards, parseTags } from '../src/lib/cards';
import { buildGraph, layoutGraph } from '../src/lib/graph';
import { strToU8, zipSync } from 'fflate';
import { buildZip } from '../src/lib/exportZip';
import { planZipImport } from '../src/lib/importZip';
import { merge3 } from '../src/lib/merge';
import { RelatedIndex, tokenize } from '../src/lib/related';
import { buildContext, pickSources } from '../src/lib/ask';
import { gitBlobSha } from '../src/sync/GitHubRemote';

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

describe('폴더', () => {
  it('상위 폴더와 빈 폴더까지 모은다', () => {
    expect(collectFolders(['a/b/x.md', 'y.md'], ['c/d'])).toEqual(['a', 'a/b', 'c', 'c/d']);
  });
  it('폴더 이름을 안전하게 바꾼다', () => {
    expect(toFolderPath(' 업무 / 회의? ')).toBe('업무/회의');
    expect(toFolderPath('.git')).toBeNull();
  });
  it('트리는 하위 폴더까지 노트 수를 세고 노트 순서를 지킨다', () => {
    const t = buildTree([note('a/2.md', ''), note('a/b/x.md', ''), note('a/1.md', ''), note('r.md', '')], ['a', 'a/b', '빈']);
    expect(t.count).toBe(4);
    expect(t.folders.map((f) => [f.path, f.count]).sort()).toEqual([['a', 3], ['빈', 0]]);
    const a = t.folders.find((f) => f.path === 'a')!;
    expect(a.notes.map((n) => n.path)).toEqual(['a/2.md', 'a/1.md']);
    expect(a.folders[0].path).toBe('a/b');
  });
  it('옮길 자리에 같은 이름이 있으면 번호를 붙이고 덮어쓰지 않는다', () => {
    const m = planMoves([['a/x.md', 'b/x.md'], ['c/x.md', 'b/x.md'], ['b/y.md', 'b/y.md']], ['a/x.md', 'c/x.md', 'b/x.md', 'b/y.md']);
    expect([...m]).toEqual([['a/x.md', 'b/x 2.md'], ['c/x.md', 'b/x 3.md']]);
  });

  it('private 밖으로 나가는 이동만 알아본다', () => {
    expect(leavesPrivate('private/a.md', 'a.md')).toBe(true);
    expect(leavesPrivate('private/x', '업무/x')).toBe(true);
    expect(leavesPrivate('private/a.md', 'private/b/a.md')).toBe(false);
    expect(leavesPrivate('a.md', 'private/a.md')).toBe(false);
  });
  it('폴더는 제자리, 자기 안, 위키로는 못 옮기고 고정 폴더는 못 움직인다', () => {
    expect(canMoveFolder('a/b', '')).toBe(true);
    expect(canMoveFolder('a', 'ab')).toBe(true);
    for (const [d, p] of [['a/b', 'a'], ['a', 'a'], ['a', 'a/b'], ['inbox', 'a'], ['a', 'wiki'], ['wiki/x', ''], ['a/wiki', '']])
      expect(canMoveFolder(d, p), `${d} → ${p}`).toBe(false);
  });

  const move = (content: string, paths: string[], moves: Map<string, string>, aliases = new Map<string, string[]>()) =>
    relinkMoved(
      content,
      moves,
      makeResolver(paths, aliases),
      makeResolver(paths.map((p) => moves.get(p) ?? p), new Map([...aliases].map(([p, a]) => [moves.get(p) ?? p, a]))),
    );
  it('경로로 건 링크만 고치고 제목·별칭·이미지 링크는 둔다', () => {
    const moves = new Map([['업무/회의.md', '일/회의.md']]);
    expect(
      move('[[업무/회의#결정|그 회의]] ![[업무/회의]] [[회의]] [[주간]] ![[attachments/a.png]] [[없음]]', ['업무/회의.md', 'z.md'], moves, new Map([['업무/회의.md', ['주간']]])),
    ).toBe('[[일/회의#결정|그 회의]] ![[일/회의]] [[회의]] [[주간]] ![[attachments/a.png]] [[없음]]');
  });
  it('옮긴 뒤 짧은 링크가 다른 노트를 가리키게 되면 전체 경로로 고친다', () => {
    // [[회의]]는 경로가 짧은 a/회의를 가리켰는데, 깊은 폴더로 옮기면 bb/회의로 바뀌어 버린다
    const moves = new Map([['a/회의.md', '보관/2026/회의.md']]);
    expect(move('[[회의]] [[bb/회의]]', ['a/회의.md', 'bb/회의.md'], moves)).toBe('[[보관/2026/회의]] [[bb/회의]]');
  });
  it('옮기지 않은 노트로 가는 링크도 지킨다', () => {
    const moves = new Map([['보관/2026/회의.md', '회의.md']]);
    expect(move('[[회의]]', ['a/회의.md', '보관/2026/회의.md'], moves)).toBe('[[a/회의]]');
  });
});

describe('인박스 AI 제안', () => {
  it('요청은 한 번만 올리고, 올리는 사이 다시 누른 요청은 남긴다', async () => {
    const st = new MemoryStorage();
    expect(await pendingExtras(st, new Map())).toBeNull();
    await st.setSetting('inboxRequest', { at: 'A', sent: false });
    const x = (await pendingExtras(st, new Map()))!;
    expect(x.changes).toEqual([{ path: 'kb/inbox-request.json', content: '{"at":"A"}\n' }]);
    await st.setSetting('inboxRequest', { at: 'B', sent: false });
    await x.onCommitted();
    expect(await st.getSetting('inboxRequest')).toEqual({ at: 'B', sent: false });
    await (await pendingExtras(st, new Map()))!.onCommitted();
    expect(await st.getSetting('inboxRequest')).toEqual({ at: 'B', sent: true });
    expect(await pendingExtras(st, new Map())).toBeNull();
  });
  it('제안을 내려받고 형식이 틀린 항목은 버린다', async () => {
    const st = new MemoryStorage();
    const text = JSON.stringify({ suggestions: [{ path: 'inbox/a.md', sha: 's', title: 'T', tags: ['x', 3], links: null }, { path: 'inbox/b.md' }, null], status: { request: 'A', error: 'token' } });
    const remote = { others: new Map([['kb/inbox.json', 'i1']]), readRaw: async () => new TextEncoder().encode(text).buffer as ArrayBuffer, writeFile: async () => {} };
    expect((await syncExtras(st, remote)).kbChanged).toBe(true);
    const got = await st.getSetting<ReturnType<typeof parseInbox>>('inboxAi');
    expect(got!.suggestions).toEqual([{ path: 'inbox/a.md', sha: 's', title: 'T', folder: '', type: undefined, tags: ['x'], links: [], reason: '' }]);
    expect(got!.status).toEqual({ request: 'A', error: 'token', remaining: 0 });
    expect((await syncExtras(st, remote)).kbChanged).toBe(false);
  });
});

describe('AI에게 묻기', () => {
  it('private 폴더와 ai: false 노트는 원문도 제목·요약도 보내지 않는다', () => {
    const notes = [
      note('업무/계약.md', '계약 공개내용'),
      note('private/연봉.md', '계약 비밀하나'),
      note('private/안/병원.md', '계약 비밀둘'),
      note('제외.md', '---\nai: false\n---\n계약 비밀셋'),
      note('업무/private/메모.md', '다른 이야기'),
    ];
    const cards = buildNoteCards(notes);
    const sources = pickSources('계약', notes, cards);
    expect(sources.map((s) => s.path)).toEqual(['업무/계약.md']);
    const sent = buildContext(sources, new Map(notes.map((n) => [n.path, n])), cards);
    expect(sent).toContain('공개내용');
    expect(sent).not.toMatch(/비밀|연봉|병원|제외/);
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

describe('노트 카드', () => {
  const d = new Date(2026, 11, 20, 9, 0);
  const notes = [
    note('회의/1월 회의.md', withCreated('A업체와 [[단가]] 협의. [[김부장]] 참석 #거래처 #계약', d)),
    note('단가.md', '---\ntags:\n  - 계약\n  - 2027\n---\n\n단가 정리. [[회의/1월 회의|회의록]]'),
    note('김부장.md', '연락처'),
    note('외톨이.md', '`#코드안태그` 그리고 색상 #fff 와 [[없는 노트]]'),
  ];
  const cards = buildNoteCards(notes);

  it('작성일, 요약(첫 줄), 폴더를 채운다', () => {
    const c = cards.get('회의/1월 회의.md')!;
    expect(c.title).toBe('1월 회의');
    expect(c.folder).toBe('회의');
    expect(displayDate(c.created!)).toBe('2026-12-20 09:00');
    expect(c.summary.startsWith('A업체와')).toBe(true);
  });

  it('링크·백링크·없는 링크를 구분한다 (별칭과 경로 링크 포함)', () => {
    expect(cards.get('회의/1월 회의.md')!.links.sort()).toEqual(['김부장.md', '단가.md']);
    expect(cards.get('회의/1월 회의.md')!.backlinks).toEqual(['단가.md']);
    expect(cards.get('김부장.md')!.backlinks).toEqual(['회의/1월 회의.md']);
    expect(cards.get('외톨이.md')!.missing).toEqual(['없는 노트']);
  });

  it('속성 목록과 본문 #태그를 모으고, 코드 안 #과 숫자로 시작하는 #은 무시한다', () => {
    expect(cards.get('회의/1월 회의.md')!.tags).toEqual(['거래처', '계약']);
    expect(cards.get('단가.md')!.tags).toEqual(['계약', '2027']);
    expect(cards.get('외톨이.md')!.tags).toEqual(['fff']);
    expect(parseTags({ tags: '[a, "b", #c]' }, '# 제목\n본문 #A')).toEqual(['a', 'b', 'c']);
  });

  it('"#태그" 검색은 속성의 태그로도 찾는다', () => {
    expect(searchNotes(notes, '#계약', cards).map((h) => h.note.path).sort()).toEqual(['단가.md', '회의/1월 회의.md']);
    expect(searchNotes(notes, '-#계약', cards).map((h) => h.note.path).sort()).toEqual(['김부장.md', '외톨이.md']);
  });
});

describe('링크 그래프', () => {
  const notes = [
    note('a.md', '[[b]] [[c]]'),
    note('b.md', '[[a]]'), // a↔b 는 선 하나
    note('c.md', '[[d]]'),
    note('d.md', ''),
    note('외톨이.md', ''),
  ];
  const cards = buildNoteCards(notes);

  it('전체 그래프: 양방향 링크는 선 하나, 연결 없는 노트도 포함', () => {
    const g = buildGraph(cards);
    expect(g.nodes.map((n) => n.id)).toEqual(['a.md', 'b.md', 'c.md', 'd.md', '외톨이.md']);
    expect(g.edges).toHaveLength(3);
    expect(g.nodes.find((n) => n.id === 'a.md')!.degree).toBe(2);
    expect(buildGraph(cards, { hideOrphans: true }).nodes.map((n) => n.id)).not.toContain('외톨이.md');
  });

  it('주변 그래프: 1단계·2단계', () => {
    expect(buildGraph(cards, { center: 'a.md' }).nodes.map((n) => n.id)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(buildGraph(cards, { center: 'a.md', depth: 2 }).nodes.map((n) => n.id)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
  });

  it('배치: 값이 유한하고, 같은 입력은 같은 결과, 연결된 노드가 더 가깝다', () => {
    const g1 = buildGraph(cards);
    const g2 = buildGraph(cards);
    expect(g1.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
    expect(g1.nodes.map((n) => [n.x, n.y])).toEqual(g2.nodes.map((n) => [n.x, n.y]));
    const pos = new Map(g1.nodes.map((n) => [n.id, n]));
    const dist = (a: string, b: string) => Math.hypot(pos.get(a)!.x - pos.get(b)!.x, pos.get(a)!.y - pos.get(b)!.y);
    expect(dist('a.md', 'b.md')).toBeLessThan(dist('b.md', 'd.md'));
  });

  it('노드 300개도 계산한다', () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({ id: String(i), label: String(i), degree: 1, x: 0, y: 0 }));
    const edges = nodes.slice(1).map((n, i) => ({ source: String(i), target: n.id }));
    const t = Date.now();
    layoutGraph(nodes, edges);
    expect(nodes.every((n) => Number.isFinite(n.x))).toBe(true);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe('속성 편집', () => {
  it('값을 바꾸고, 목록을 쓰고, 빈 값은 지우며 다른 줄은 그대로 둔다', () => {
    const src = '---\nid: x1\ncreated: 2026-12-21T09:00:00+09:00\ntags:\n  - a\n  - b\n# 메모 줄\n---\n\n본문';
    const out = updateFrontmatter(src, { type: '회의록', tags: ['a', 'c'], id: null, people: ['김철수', '이영희'] });
    expect(out).toBe(
      '---\ncreated: 2026-12-21T09:00:00+09:00\ntags: [a, c]\n# 메모 줄\ntype: 회의록\npeople: [김철수, 이영희]\n---\n\n본문',
    );
    const { meta } = splitFrontmatter(out);
    expect(parseList(meta.tags)).toEqual(['a', 'c']);
    expect(parseList(meta.people)).toEqual(['김철수', '이영희']);
  });

  it('속성 영역이 없으면 만들고, 모두 지우면 영역도 없앤다', () => {
    const made = updateFrontmatter('본문', { pinned: true });
    expect(made).toBe('---\npinned: true\n---\n\n본문');
    expect(updateFrontmatter(made, { pinned: null })).toBe('본문');
  });

  it('특수 문자가 있는 값은 따옴표로 감싼다', () => {
    expect(updateFrontmatter('', { title: '가: 나', due: '2026-12-29' })).toBe('---\ntitle: "가: 나"\ndue: 2026-12-29\n---\n');
  });

  it('새 노트에 id와 작성일을 넣는다', () => {
    const c = newNoteContent('본문', new Date(2026, 11, 21, 9, 0), { type: '메모' });
    const { meta, body } = splitFrontmatter(c);
    expect(meta.id).toMatch(/^20261221-[a-z0-9]{6}$/);
    expect(meta.created.startsWith('2026-12-21T09:00:00')).toBe(true);
    expect(meta.type).toBe('메모');
    expect(body).toBe('본문');
  });
});

describe('이름 바꾸면 링크 수정', () => {
  const paths = ['회의/1월 회의.md', '단가.md', '다른/단가.md'];
  const resolve = makeResolver(paths, new Map([['단가.md', ['가격']]]));

  it('제목·경로·제목#·별칭 표시를 유지하며 고친다', () => {
    const src = '[[단가]] [[단가#요약]] [[단가|여기]] ![[단가]] [[다른/단가]] [[가격]] `[[단가]]`';
    const out = rewriteLinks(src, '단가.md', '자료/단가표.md', resolve, true);
    expect(out).toBe('[[단가표]] [[단가표#요약]] [[단가표|여기]] ![[단가표]] [[다른/단가]] [[가격]] `[[단가표]]`');
  });

  it('새 제목이 겹치면 경로로, 원래 경로로 걸었으면 경로로 쓴다', () => {
    expect(rewriteLinks('[[단가]]', '단가.md', 'x/회의.md', resolve, false)).toBe('[[x/회의]]');
    expect(rewriteLinks('[[회의/1월 회의]]', '회의/1월 회의.md', '회의/2월 회의.md', resolve, true)).toBe('[[회의/2월 회의]]');
  });
});

describe('링크 안 된 언급', () => {
  const terms = [
    { term: '김부장', target: '김철수.md', title: '김철수' },
    { term: '김철수', target: '김철수.md', title: '김철수' },
    { term: '프로젝트', target: '프로젝트.md', title: '프로젝트' },
    { term: 'API', target: 'API.md', title: 'API' },
    { term: '2026-12-20', target: 'd.md', title: '2026-12-20' },
  ];

  it('조사가 붙은 한글도 찾고, 링크·코드·주소·속성 영역과 단어 중간은 건너뛴다', () => {
    const src = '---\nmemo: 김부장\n---\n김부장이 [[김철수]]와 프로젝트A 논의. 프로젝트 일정. `김부장` https://x.com/API APIs API 2026-12-20';
    const found = findMentions(src, terms).map((m) => m.text);
    expect(found).toEqual(['김부장', '프로젝트', 'API']);
  });

  it('제목이면 [[제목]], 별칭이면 [[제목|별칭]]으로 바꾼다', () => {
    const src = '김부장이 오늘 김철수 님과';
    expect(linkMentions(src, findMentions(src, terms))).toBe('[[김철수|김부장]]이 오늘 [[김철수]] 님과');
  });
});

describe('할 일', () => {
  const src = '---\ntags: [a]\n---\n- [ ] 계약서 보내기 📅 2026-12-29\n* [x] 견적\n```\n- [ ] 코드 안\n```\n> 1. [ ] 인용 안 due:2027-01-05\n- 그냥 목록';

  it('코드 밖의 할 일과 기한을 찾는다', () => {
    const t = extractTasks(src);
    expect(t.map((x) => [x.line, x.done, x.due])).toEqual([
      [3, false, '2026-12-29'],
      [4, true, undefined],
      [8, false, '2027-01-05'],
    ]);
    expect(taskLabel(t[0].text)).toBe('계약서 보내기');
  });

  it('체크 상태를 바꾼다', () => {
    const out = toggleTaskLine(src, 3);
    expect(out.split('\n')[3]).toBe('- [x] 계약서 보내기 📅 2026-12-29');
    expect(toggleTaskLine(out, 4).split('\n')[4]).toBe('* [ ] 견적');
    expect(toggleTaskLine(src, 9)).toBe(src);
  });
});

describe('아웃라인과 보기 화면', () => {
  it('코드 밖의 제목을 찾고, 보기 화면의 id와 맞춘다', () => {
    const src = '# 회의 **요약**\n```\n# 코드\n```\n## 결정 사항';
    const h = extractHeadings(src);
    expect(h.map((x) => [x.level, x.line])).toEqual([[1, 0], [2, 4]]);
    const html = renderMarkdown(src, () => true);
    for (const x of h) expect(html).toContain(`id="${x.id}"`);
    expect(headingId('결정 사항')).toBe('h-결정-사항');
  });

  it('콜아웃, 이미지 첨부, 노트 끼워 넣기(한 단계만), 제목 링크', () => {
    const html = renderMarkdown('> [!warning] 조심\n> 내용\n\n![[attachments/a.png|300]]\n\n![[다른 노트]]\n\n[[단가#요약|요약 보기]]', {
      exists: () => true,
      embed: (t) => (t === '다른 노트' ? { title: '다른 노트', content: '---\nid: 1\n---\n안쪽 ![[다른 노트]]' } : undefined),
    });
    expect(html).toContain('class="callout callout-warning"');
    expect(html).toContain('<div class="callout-title">조심</div>');
    expect(html).toContain('data-attachment="attachments/a.png"');
    expect(html).toContain('width="300"');
    expect(html).toContain('class="embed"');
    expect(html.match(/class="embed"/g)).toHaveLength(1);
    expect(html).toContain('data-heading="h-요약"');
    expect(html).not.toContain('id: 1');
  });
});

describe('검색 조건', () => {
  it('문구, 제외, 조건, 태그를 나눈다', () => {
    expect(parseQuery('회의 "단가 인하" -보류 #계약 type:회의록 person:김 folder:inbox')).toEqual({
      terms: ['회의', '단가 인하'],
      excludes: ['보류'],
      filters: [
        { key: 'tag', value: '계약', negate: false },
        { key: 'type', value: '회의록', negate: false },
        { key: 'people', value: '김', negate: false },
        { key: 'path', value: 'inbox', negate: false },
      ],
    });
  });

  it('속성·초성·기간으로 찾는다', () => {
    const d = new Date(2026, 11, 20);
    const ns = [
      note('회의록.md', newNoteContent('단가 인하 결정', d, { type: '회의록', project: 'A', people: ['김철수'] })),
      note('아이디어.md', newNoteContent('- [ ] 해 보기', new Date(2026, 10, 1), { type: '아이디어', pinned: true })),
    ];
    const cs = buildNoteCards(ns);
    const find = (q: string) => searchNotes(ns, q, cs).map((h) => h.note.path);
    expect(find('type:회의록 project:a')).toEqual(['회의록.md']);
    expect(find('people:김철수 "인하 결정"')).toEqual(['회의록.md']);
    expect(find('ㅎㅇㄹ')).toEqual(['회의록.md']);
    expect(find('has:task')).toEqual(['아이디어.md']);
    expect(find('is:pinned')).toEqual(['아이디어.md']);
    expect(find('after:2026-12-01')).toEqual(['회의록.md']);
    expect(find('before:2026-11-30')).toEqual(['아이디어.md']);
    expect(find('-type:회의록')).toEqual(['아이디어.md']);
    expect(toChosung('회의록 A')).toBe('ㅎㅇㄹ A');
  });

  it('별칭으로도 찾고, 카드에 속성이 들어간다', () => {
    const ns = [note('김철수.md', '---\naliases: [김부장]\nstatus: 진행\ndue: 2026-12-29\n---\n연락처')];
    const cs = buildNoteCards(ns);
    expect(searchNotes(ns, '김부장', cs).length).toBe(1);
    expect(cs.get('김철수.md')).toMatchObject({ aliases: ['김부장'], status: '진행', due: '2026-12-29', pinned: false });
  });
});

describe('템플릿과 데일리 노트', () => {
  const d = new Date(2026, 11, 21, 14, 5);

  it('기본 템플릿으로 새 노트를 만들고 변수를 채운다', () => {
    const tpl = listTemplates([]).find((t) => t.name === '회의록')!;
    const c = contentFromTemplate(tpl, '1월 회의', d);
    const { meta, body } = splitFrontmatter(c);
    expect(meta.type).toBe('회의록');
    expect(meta.id).toBeTruthy();
    expect(body).toContain('- 일시: 2026-12-21 14:05');
  });

  it('사용자 템플릿이 같은 이름의 기본 템플릿을 대신하고, 있는 속성은 덮어쓰지 않는다', () => {
    const user = note('templates/회의록.md', '---\ntype: 미팅\nproject: B\n---\n# {{title}}');
    const tpls = listTemplates([user]);
    expect(tpls.filter((t) => t.name === '회의록')).toHaveLength(1);
    expect(tpls[0].path).toBe('templates/회의록.md');
    const r = mergeTemplateProps('---\ntype: 메모\n---\n본문', tpls[0], '제목', d);
    expect(splitFrontmatter(r.content).meta).toEqual({ type: '메모', project: 'B' });
    expect(r.body).toBe('# 제목');
  });

  it('데일리 경로와 날짜 이동', () => {
    expect(dailyPath(d)).toBe('daily/2026-12-21.md');
    expect(dailyDate('daily/2026-12-21.md')!.getDate()).toBe(21);
    expect(dailyDate('inbox/2026-12-21.md')).toBeUndefined();
    expect(dailyPath(shiftDays(d, 11))).toBe('daily/2027-01-01.md');
  });
});

describe('태그 관리', () => {
  it('속성과 본문, 하위 태그까지 바꾸고 코드 안은 두며 중복은 합친다', () => {
    const src = '---\ntags: [계약서, 거래처]\n---\n#계약서 진행 #계약서/초안 #계약서류 `#계약서`';
    const out = renameTag(src, '계약서', '계약');
    expect(out).toBe('---\ntags: [계약, 거래처]\n---\n#계약 진행 #계약/초안 #계약서류 `#계약서`');
    expect(renameTag('---\ntags: [a, b]\n---\n', 'a', 'b')).toBe('---\ntags: [b]\n---\n');
  });

  it('태그별 노트 수', () => {
    const cs = buildNoteCards([note('1.md', '#a #b'), note('2.md', '#A')]);
    expect(tagCounts(cs.values())).toEqual([
      { tag: 'a', count: 2 },
      { tag: 'b', count: 1 },
    ]);
  });
});

describe('첨부와 AI 카드 동기화', () => {
  it('안 올린 첨부만 올리고, kb/notes.jsonl 이 바뀌면 받는다', async () => {
    const storage = new MemoryStorage();
    await storage.putFile({ path: 'attachments/a.png', data: new Blob([new Uint8Array([1, 2])]), uploaded: false });
    await storage.putFile({ path: 'attachments/b.png', data: new Blob([new Uint8Array([3])]), uploaded: true });
    const written: string[] = [];
    const kb = '{"path":"a.md","summary":"요약"}\n깨진 줄\n{"path":"b.md","tags":["x"]}\n';
    const remote = {
      others: new Map([['kb/notes.jsonl', 'k1']]),
      readRaw: async () => new TextEncoder().encode(kb).buffer as ArrayBuffer,
      writeFile: async (p: string) => void written.push(p),
    };
    const r = await syncExtras(storage, remote);
    expect(written).toEqual(['attachments/a.png']);
    expect(r).toMatchObject({ uploaded: 1, kbChanged: true, errors: [] });
    expect((await storage.getFile('attachments/a.png'))!.uploaded).toBe(true);
    expect((await storage.getSetting<{ cards: unknown[] }>('kb'))!.cards).toHaveLength(2);
    expect((await syncExtras(storage, remote)).kbChanged).toBe(false);
  });

  it('AI 카드는 요약·태그·개체를 덧붙이고, 바뀐 노트는 표시한다', () => {
    const ns = [note('a.md', '첫 줄 #x'), note('b.md', '둘')];
    const ai = new Map(parseJsonl('{"path":"a.md","summary":"AI 요약","tags":["y","X"],"entities":["김철수"],"sha":"s1"}\n{"path":"b.md","summary":"옛 요약","sha":"old"}').map((c) => [c.path, c]));
    const cs = buildNoteCards(ns, ai, (_p, sha) => sha === 's1');
    expect(cs.get('a.md')).toMatchObject({ summary: 'AI 요약', aiSummary: true, aiStale: false, tags: ['x', 'y'], entities: ['김철수'] });
    expect(cs.get('b.md')!.aiStale).toBe(true);
  });

  it('첨부 파일 이름', () => {
    const p = attachmentPath({ name: 'IMG_1.JPG' }, new Date(2026, 11, 21, 9, 8, 7));
    expect(p).toMatch(/^attachments\/20261221-090807-[a-z0-9]{1,4}\.jpg$/);
    expect(attachmentPath({ type: 'image/jpeg' })).toMatch(/\.jpg$/);
  });
});

describe('목록 미리보기 글자', () => {
  it('링크·강조·목록 기호를 빼고 읽을 글자만 남긴다', () => {
    expect(previewLine('[[김철수 부장|김부장]]이 **단가** 얘기 [[폴더/노트#제목]] ![[attachments/a.png]]')).toBe('김부장이 단가 얘기 노트 (첨부)');
    expect(previewLine('- [ ] 할 일 `코드`')).toBe('할 일 코드');
    expect(previewLine('> [!tip] 참고')).toBe('참고');
  });
});

describe('3-way 병합', () => {
  it('서로 다른 곳을 고치면 합친다', () => {
    expect(merge3('a\nb\nc\nd', 'A\nb\nc\nd', 'a\nb\nc\nD')).toBe('A\nb\nc\nD');
  });
  it('한쪽은 줄 추가, 한쪽은 다른 곳 삭제', () => {
    expect(merge3('a\nb\nc', 'a\nnew\nb\nc', 'a\nb')).toBe('a\nnew\nb');
  });
  it('같은 수정은 한 번만', () => {
    expect(merge3('a\nb\nc\nd', 'a\nB\nc\nD', 'a\nB\nc\nd')).toBe('a\nB\nc\nD');
  });
  it('같은 자리를 다르게 고치면 null', () => {
    expect(merge3('a\nb\nc', 'a\nX\nc', 'a\nY\nc')).toBeNull();
  });
  it('양쪽이 끝에 각각 덧붙이면 null (순서를 정할 수 없음)', () => {
    expect(merge3('a', 'a\n폰', 'a\nPC')).toBeNull();
  });
  it('속성(frontmatter)과 본문을 따로 고친 경우', () => {
    const base = '---\nstatus: 진행\n---\n# 제목\n본문';
    expect(merge3(base, base.replace('진행', '완료'), base + '\n추가')).toBe('---\nstatus: 완료\n---\n# 제목\n본문\n추가');
  });
  it('git blob sha를 git과 같게 계산한다', async () => {
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(await gitBlobSha(new TextEncoder().encode('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });
});

describe('3-way 병합 (붙은 줄)', () => {
  it('바로 붙은 두 줄을 양쪽에서 고치면 git처럼 충돌로 본다', () => {
    expect(merge3('x\ny', 'x PC\ny', 'x\ny 폰')).toBeNull();
  });
});

describe('전체 백업', () => {
  it('노트·이미지·앱 데이터를 넣고 그대로 되살린다', async () => {
    const { buildBackup } = await import('../src/lib/exportZip');
    const zip = buildBackup({
      notes: [note('a.md', '# A'), note('폴더/b.md', 'B')],
      files: [{ path: 'attachments/p.png', bytes: new Uint8Array([137, 80, 78, 71]) }],
      data: { trash: [{ path: 'old.md', content: '옛', deletedAt: 1 }], savedSearches: [{ name: '할 일', query: 'has:task' }] },
    });
    const plan = planZipImport(zip, new Map([['a.md', '# A']]), new Set());
    expect(plan.notes.map((n) => n.path)).toEqual(['폴더/b.md']);
    expect(plan.duplicates).toBe(1);
    expect(plan.files.map((f) => [f.path, [...f.bytes]])).toEqual([['attachments/p.png', [137, 80, 78, 71]]]);
    expect(plan.data.trash).toEqual([{ path: 'old.md', content: '옛', deletedAt: 1 }]);
    expect(plan.data.savedSearches).toEqual([{ name: '할 일', query: 'has:task' }]);
    expect(plan.data.backup).toMatchObject({ app: 'MD 노트', notes: 2, files: 1 });
    expect(plan.skipped).toBe(0);
    // 이미 있는 이미지는 건너뛴다
    expect(planZipImport(zip, new Map(), new Set(['attachments/p.png'])).files).toEqual([]);
  });
  it('백업에 GitHub 설정을 넣지 않는다', async () => {
    const { buildBackup } = await import('../src/lib/exportZip');
    const zip = buildBackup({ notes: [note('a.md', 'x')], data: { trash: [] } });
    const names = Object.keys((await import('fflate')).unzipSync(zip));
    expect(names.sort()).toEqual(['.md-notes/backup.json', '.md-notes/trash.json', 'a.md']);
  });
});

describe('관련 노트', () => {
  const ns = [
    note('a.md', '---\ntags: [거래처]\npeople: [김철수]\n---\nA사 단가 협상과 계약 조건, 납품 일정'),
    note('b.md', 'B사와 단가 협상. 계약 조건을 다시 봐야 함'),
    note('c.md', '---\npeople: [김철수]\n---\n점심 메뉴'),
    note('d.md', '여행 계획: 제주도 숙소와 비행기'),
    note('e.md', '[[a]] 에 대한 메모, 단가'),
    note('f.md', '제주도 맛집'),
  ];
  const cards = buildNoteCards(ns);
  const idx = new RelatedIndex();
  idx.update(ns);

  it('비슷한 낱말과 같은 사람으로 찾고, 이미 링크된 노트는 뺀다', () => {
    const r = idx.find('a.md', cards);
    const paths = r.map((x) => x.path);
    expect(paths).toContain('b.md');
    expect(paths).toContain('c.md');
    expect(paths).not.toContain('e.md');
    expect(paths).not.toContain('d.md');
    expect(r.find((x) => x.path === 'b.md')!.reasons.join(' ')).toMatch(/단가|협상|계약/);
    expect(r.find((x) => x.path === 'c.md')!.reasons).toContain('김철수');
  });
  it('조사를 떼고 비교한다', () => {
    expect(tokenize('계약을 협상에서 단가는')).toEqual(['계약', '협상', '단가']);
  });
  it('내용이 바뀌면 다시 계산한다', () => {
    idx.update(ns.map((n) => (n.path === 'd.md' ? { ...n, content: '단가 협상 계약 조건 정리' } : n)));
    expect(idx.find('a.md', cards).map((x) => x.path)).toContain('d.md');
  });
});

describe('위키와 AI 그래프', () => {
  it('위키가 건 링크는 백링크가 아니라 wikiRefs로 간다', () => {
    const cs = buildNoteCards([note('a.md', '[[b]]'), note('b.md', ''), note('wiki/김철수 (위키).md', '---\nai: generated\n---\n[[b]] [[a]]')]);
    expect(cs.get('b.md')!.backlinks).toEqual(['a.md']);
    expect(cs.get('b.md')!.wikiRefs).toEqual(['wiki/김철수 (위키).md']);
  });
  it('위키 경로 규칙이 노트 저장소 도구와 같다', async () => {
    const { wikiPathOf } = await import('../src/lib/paths');
    expect(wikiPathOf('김철수')).toBe('wiki/김철수 (위키).md');
    expect(wikiPathOf('A/B: "C"')).toBe('wiki/A B C (위키).md');
  });
  it('kb/graph.json의 주제 노드를 그래프에 더한다', async () => {
    const { parseKbGraph } = await import('../src/sync/extras');
    const g = parseKbGraph(JSON.stringify({ nodes: [{ id: 'a.md', kind: 'note', title: 'a' }, { id: 'tag:x', kind: 'tag', title: 'x' }, { id: 'bad' }], edges: [{ from: 'a.md', to: 'tag:x', type: 'tag' }, { from: 'b.md', to: 'tag:x' }, { from: 1 }] }), 's1');
    expect(g.nodes).toHaveLength(2);
    expect(g.edges).toHaveLength(2);
    const cs = buildNoteCards([note('a.md', ''), note('b.md', '')]);
    const graph = buildGraph(cs, { extra: g });
    expect(graph.nodes.find((n) => n.id === 'tag:x')).toMatchObject({ kind: 'tag', label: 'x', degree: 2 });
    expect(graph.edges).toHaveLength(2);
    expect(buildGraph(cs).nodes).toHaveLength(2);
  });
});

describe('수식 문법', () => {
  const r = (md: string) => renderMarkdown(md, () => true);
  it('$$ 블록과 $ 글 안 수식을 표시한다', () => {
    expect(r('$$\nE = mc^2\n$$')).toContain('<div class="math math-block" data-tex="E = mc^2">');
    expect(r('넓이는 $\\pi r^2$ 이다')).toContain('<span class="math math-inline" data-tex="\\pi r^2">');
  });
  it('돈 표기는 수식이 아니다', () => {
    expect(r('가격은 $5와 $10 사이')).not.toContain('math');
    expect(r('$ 5 $')).not.toContain('math');
  });
  it('코드 안의 $는 그대로', () => {
    expect(r('`$x$`')).not.toContain('math');
    expect(r('```\n$$a$$\n```')).not.toContain('math-block');
  });
  it('수식 안의 < > 는 이스케이프한다', () => {
    expect(r('$a<b$')).toContain('data-tex="a&lt;b"');
  });
});

describe('표 편집', () => {
  const T = ['| 이름 | 나이 |', '| --- | ---: |', '| 철수 | 30 |'];
  it('표 범위를 찾는다 (구분줄이 있어야 표)', async () => {
    const { findTable } = await import('../src/lib/table');
    expect(findTable(['글', ...T, '끝'], 2)).toEqual({ start: 1, end: 4 });
    expect(findTable(['| a |', '| b |'], 0)).toBeNull();
    expect(findTable(['글'], 0)).toBeNull();
  });
  it('한글 폭을 2칸으로 계산해 줄을 맞추고 정렬을 지킨다', async () => {
    const { formatTable } = await import('../src/lib/table');
    expect(formatTable(['|이름|나이|', '|-|-:|', '|김철수|7|', '|a|'])).toEqual([
      '| 이름   | 나이 |',
      '| ------ | ---: |',
      '| 김철수 |    7 |',
      '| a      |      |',
    ]);
  });
  it('행·열 추가와 삭제, 커서 위치', async () => {
    const { editTable } = await import('../src/lib/table');
    const row = editTable(T, 2, 0, 'row');
    expect(row.lines).toHaveLength(4);
    expect(row.row).toBe(3);
    const fromHeader = editTable(T, 0, 0, 'row');
    expect(fromHeader.row).toBe(2);
    const col = editTable(T, 2, 0, 'col');
    expect(col.lines[0]).toMatch(/^\| 이름 \|\s+\| 나이 \|$/);
    expect(col.col).toBe(1);
    expect(editTable(T, 2, 1, 'delcol').lines[2]).toBe('| 철수 |');
    expect(editTable(T, 2, 0, 'delrow').lines).toHaveLength(2);
    expect(editTable(T, 0, 0, 'delrow').lines).toHaveLength(3);
  });
  it('이스케이프된 | 는 칸을 나누지 않는다', async () => {
    const { parseRow, cellIndexAt } = await import('../src/lib/table');
    expect(parseRow('| a \\| b | c |')).toEqual(['a \\| b', 'c']);
    expect(cellIndexAt('| a | b |', 6)).toBe(1);
  });
});

describe('AI에게 묻기: 노트 고르기', () => {
  const ns = [
    note('회의.md', '---\npeople: [김철수]\n---\nA사 단가 협상, 계약 일정'),
    note('일기.md', '---\nai: false\n---\n김철수 단가 비밀'),
    note('여행.md', '제주도 여행 계획'),
    note('templates/회의록.md', '단가 템플릿'),
    note('wiki/김철수 (위키).md', '---\nai: generated\n---\n김철수 정리 [[회의]]'),
  ];
  const cards = buildNoteCards(ns);
  it('질문과 관련된 노트를 고르고 ai: false·템플릿은 빼며 위키를 앞에 둔다', async () => {
    const { pickSources } = await import('../src/lib/ask');
    const r = pickSources('김철수와 단가 얘기는?', ns, cards).map((s) => s.path);
    expect(r).toContain('회의.md');
    expect(r).toContain('wiki/김철수 (위키).md');
    expect(r).not.toContain('일기.md');
    expect(r).not.toContain('templates/회의록.md');
    expect(r).not.toContain('여행.md');
  });
  it('보낼 자료에 ai: false 노트가 목록에도 들어가지 않는다', async () => {
    const { pickSources, buildContext } = await import('../src/lib/ask');
    const sources = pickSources('단가', ns, cards);
    const ctx = buildContext(sources, new Map(ns.map((n) => [n.path, n])), cards);
    expect(ctx).toContain('<note path="회의.md"');
    expect(ctx).not.toContain('비밀');
    expect(ctx).not.toContain('일기');
    expect(ctx).toContain('여행');
  });
});
