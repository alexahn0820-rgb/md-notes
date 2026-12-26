import { useEffect, useMemo, useState } from 'react';
import type { NoteCard } from '../lib/cards';
import { displayDate, splitFrontmatter, type PropValue } from '../lib/frontmatter';
import { extractHeadings } from '../lib/outline';
import type { Mention } from '../lib/mentions';
import { stemOf } from '../lib/paths';
import type { Revision } from '../sync/GitHubRemote';
import type { RenderContext } from '../lib/markdown';
import { Preview } from './Preview';

import type { Related } from '../lib/related';
import { TYPE_PRESETS, type PropOptions } from '../lib/props';
export { TYPE_PRESETS, type PropOptions };
export const STATUS_PRESETS = ['진행', '대기', '완료', '보류'];


interface Props {
  card: NoteCard;
  content: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  options: PropOptions;
  onProps: (updates: Record<string, PropValue>) => void;
  onOpen: (path: string) => void;
  /** 관련 노트 추천 (정보 패널을 열었을 때만 계산) */
  related?: Related[];
  /** 관련 노트를 이 노트 끝에 [[링크]]로 걸기 */
  onLinkRelated?: (path: string) => void;
  onCreate: (target: string) => void;
  onTag: (tag: string) => void;
  onGraph: () => void;
  onGotoLine: (line: number, headingId?: string) => void;
  /** 이 노트 안에서 다른 노트를 언급했지만 링크가 없는 곳 */
  mentionsOut: Mention[];
  onLinkOut: () => void;
  /** 다른 노트가 이 노트를 언급했지만 링크가 없는 곳 */
  mentionsIn: { path: string; count: number }[];
  onLinkIn: (path: string) => void;
  /** GitHub 기록 (동기화를 켰을 때만) */
  history?: { list: () => Promise<Revision[]>; read: (sha: string) => Promise<string> };
  onRestore: (content: string) => void;
  previewContext: RenderContext;
}

/** 입력이 끝났을 때(포커스가 빠지거나 Enter) 저장하는 칸 */
function Field({
  label,
  value,
  onCommit,
  list,
  placeholder,
  type = 'text',
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  list?: string;
  placeholder?: string;
  type?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v.trim() !== value) onCommit(v.trim());
  };
  return (
    <label className="prop">
      <span>{label}</span>
      <input
        type={type}
        value={v}
        list={list}
        placeholder={placeholder}
        onChange={(e) => {
          setV(e.target.value);
          if (type === 'date') onCommit(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}

const toList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

export function InfoPanel(p: Props) {
  const { card } = p;
  const headings = useMemo(() => extractHeadings(p.content), [p.content]);
  const fmTags = useMemo(() => {
    const raw = splitFrontmatter(p.content).meta.tags ?? '';
    return toList(raw.replace(/^\[|\]$/g, '')).map((t) => t.replace(/^["'#]|["']$/g, ''));
  }, [p.content]);
  const [revs, setRevs] = useState<Revision[] | null>(null);
  const [revErr, setRevErr] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ rev: Revision; content: string } | null>(null);
  useEffect(() => {
    setRevs(null);
    setRevErr(null);
    setViewing(null);
  }, [card.path]);

  const overdue = card.due && card.due < new Date().toISOString().slice(0, 10);

  return (
    <details className="backlinks info" open={p.open} onToggle={(e) => p.onToggle(e.currentTarget.open)}>
      <summary>
        연결 {card.links.length} · 백링크 {card.backlinks.length}
        {card.tags.length > 0 && ` · 태그 ${card.tags.length}`}
        {card.tasks.open > 0 && ` · 할 일 ${card.tasks.open}`}
        {p.mentionsOut.length + p.mentionsIn.length > 0 && ` · 연결 제안 ${p.mentionsOut.length + p.mentionsIn.length}`}
      </summary>
      <p className="card-facts">
        {card.created && `작성 ${displayDate(card.created)} · `}
        수정 {new Date(card.updatedAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}
      </p>

      {card.aiSummary && (
        <div className="card-section ai">
          <h3>AI 요약 {card.aiStale && <span className="badge warn">노트가 바뀜 · 다음 정리 때 갱신</span>}</h3>
          <p className="small">{card.summary}</p>
          {card.entities.length > 0 && (
            <div className="chips">
              {card.entities.map((e) => (
                <span key={e} className="chip plain">{e}</span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card-section">
        <h3>속성</h3>
        <datalist id="dl-types">{p.options.types.map((t) => <option key={t} value={t} />)}</datalist>
        <datalist id="dl-projects">{p.options.projects.map((t) => <option key={t} value={t} />)}</datalist>
        <datalist id="dl-people">{p.options.people.map((t) => <option key={t} value={t} />)}</datalist>
        <div className="props">
          <Field label="종류" value={card.type ?? ''} list="dl-types" placeholder="메모, 회의록…" onCommit={(v) => p.onProps({ type: v || null })} />
          <label className="prop">
            <span>상태</span>
            <select value={card.status ?? ''} onChange={(e) => p.onProps({ status: e.target.value || null })}>
              <option value="">없음</option>
              {[...new Set([...STATUS_PRESETS, card.status ?? ''])].filter(Boolean).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <Field label="프로젝트" value={card.project ?? ''} list="dl-projects" onCommit={(v) => p.onProps({ project: v || null })} />
          <Field label="기한" type="date" value={card.due ?? ''} onCommit={(v) => p.onProps({ due: v || null })} />
          <Field label="사람" value={card.people.join(', ')} list="dl-people" placeholder="쉼표로 구분" onCommit={(v) => p.onProps({ people: toList(v) })} />
          <Field label="별칭" value={card.aliases.join(', ')} placeholder="다른 이름, 쉼표로 구분" onCommit={(v) => p.onProps({ aliases: toList(v) })} />
          <Field label="태그" value={fmTags.join(', ')} placeholder="쉼표로 구분 (본문 #태그는 그대로)" onCommit={(v) => p.onProps({ tags: toList(v).map((t) => t.replace(/^#/, '')) })} />
        </div>
        <div className="toggles">
          <label>
            <input type="checkbox" checked={card.pinned} onChange={(e) => p.onProps({ pinned: e.target.checked || null })} /> 목록 위에 고정
          </label>
          <label>
            <input type="checkbox" checked={card.aiExcluded} onChange={(e) => p.onProps({ ai: e.target.checked ? false : null })} /> AI 정리에서 제외
          </label>
        </div>
        {overdue && card.status !== '완료' && <p className="err small">기한이 지났습니다.</p>}
      </div>

      {card.tags.length > 0 && (
        <div className="card-section">
          <h3>태그</h3>
          <div className="chips">
            {card.tags.map((t) => (
              <button key={t} className="chip" onClick={() => p.onTag(t)}>#{t}</button>
            ))}
          </div>
        </div>
      )}

      {headings.length > 0 && (
        <div className="card-section">
          <h3>목차</h3>
          <ul className="outline">
            {headings.map((h) => (
              <li key={h.line} style={{ paddingLeft: (h.level - 1) * 14 }}>
                <button onClick={() => p.onGotoLine(h.line, h.id)}>{h.text}</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card-section">
        <h3>이 노트가 링크한 노트</h3>
        {card.links.length || card.missing.length ? (
          <div className="chips">
            {card.links.map((path) => (
              <button key={path} className="chip" onClick={() => p.onOpen(path)}>{stemOf(path)}</button>
            ))}
            {card.missing.map((t) => (
              <button key={t} className="chip missing" title="아직 없는 노트 (누르면 만듭니다)" onClick={() => p.onCreate(t)}>{t}</button>
            ))}
          </div>
        ) : (
          <p className="muted small">없음. 본문에 [[노트 제목]]을 쓰면 연결됩니다.</p>
        )}
      </div>

      {card.wikiRefs.length > 0 && (
        <div className="card-section">
          <h3>이 노트를 다룬 위키</h3>
          <div className="chips">
            {card.wikiRefs.map((path) => (
              <button key={path} className="chip wiki" onClick={() => p.onOpen(path)}>{stemOf(path).replace(/ \(위키\)$/, '')}</button>
            ))}
          </div>
        </div>
      )}

      <div className="card-section">
        <h3>백링크 (이 노트를 링크한 노트)</h3>
        {card.backlinks.length ? (
          <div className="chips">
            {card.backlinks.map((path) => (
              <button key={path} className="chip" onClick={() => p.onOpen(path)}>{stemOf(path)}</button>
            ))}
          </div>
        ) : (
          <p className="muted small">없음</p>
        )}
      </div>

      {p.related && (
        <div className="card-section">
          <h3>관련 노트</h3>
          {p.related.length ? (
            <ul className="related-list">
              {p.related.map((r) => (
                <li key={r.path}>
                  <button className="related-title" onClick={() => p.onOpen(r.path)}>{r.title}</button>
                  {p.onLinkRelated && (
                    <button className="btn small-btn" title="이 노트 끝에 [[링크]]로 추가" onClick={() => p.onLinkRelated!(r.path)}>링크 걸기</button>
                  )}
                  <div className="muted small">{r.reasons.join(' · ')}</div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">아직 없음. 태그·사람·프로젝트를 적거나 노트가 늘어나면 보입니다.</p>
          )}
        </div>
      )}

      {(p.mentionsOut.length > 0 || p.mentionsIn.length > 0) && (
        <div className="card-section">
          <h3>링크 안 된 언급</h3>
          {p.mentionsOut.length > 0 && (
            <div className="mention-row">
              <span className="small">
                이 노트에서 다른 노트 이름 {p.mentionsOut.length}곳:{' '}
                {[...new Set(p.mentionsOut.map((m) => m.text))].slice(0, 6).join(', ')}
              </span>
              <button className="btn small-btn" onClick={p.onLinkOut}>모두 링크로</button>
            </div>
          )}
          {p.mentionsIn.map((m) => (
            <div key={m.path} className="mention-row">
              <button className="chip" onClick={() => p.onOpen(m.path)}>{stemOf(m.path)}</button>
              <span className="small muted">에서 {m.count}곳 언급</span>
              <button className="btn small-btn" onClick={() => p.onLinkIn(m.path)}>링크로</button>
            </div>
          ))}
        </div>
      )}

      {p.history && (
        <div className="card-section">
          <h3>이전 버전 (GitHub)</h3>
          {!revs && (
            <button
              className="btn small-btn"
              onClick={() => {
                setRevErr(null);
                p.history!.list().then(setRevs, (e) => setRevErr(e instanceof Error ? e.message : String(e)));
              }}
            >
              기록 불러오기
            </button>
          )}
          {revErr && <p className="err small">{revErr}</p>}
          {revs && !revs.length && <p className="muted small">아직 GitHub에 올라간 기록이 없습니다.</p>}
          {revs && revs.length > 0 && (
            <ul className="revs">
              {revs.map((r) => (
                <li key={r.sha}>
                  <button
                    onClick={() =>
                      p.history!.read(r.sha).then(
                        (content) => setViewing({ rev: r, content }),
                        (e) => setRevErr(e instanceof Error ? e.message : String(e)),
                      )
                    }
                  >
                    {new Date(r.date).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}
                    <span className="muted"> · {r.message}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <button className="btn" onClick={p.onGraph}>그래프에서 보기</button>

      {viewing && (
        <div className="modal" onClick={() => setViewing(null)}>
          <div className="sheet tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <strong>{new Date(viewing.rev.date).toLocaleString('ko-KR')} 버전</strong>
              <button className="icon-btn text" onClick={() => setViewing(null)}>닫기</button>
            </div>
            <div className="sheet-body">
              <Preview content={viewing.content} context={p.previewContext} onLink={() => {}} />
            </div>
            <div className="row sheet-foot">
              <button
                className="btn primary"
                onClick={() => {
                  if (confirm('지금 내용을 이 버전으로 바꿀까요? (지금 내용도 GitHub 기록에 남아 있습니다)')) {
                    p.onRestore(viewing.content);
                    setViewing(null);
                  }
                }}
              >
                이 버전으로 되돌리기
              </button>
            </div>
          </div>
        </div>
      )}
    </details>
  );
}
