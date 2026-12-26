import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NoteCard } from '../lib/cards';
import { buildGraph, type GraphNode } from '../lib/graph';
import { Icon } from './Icon';
import type { KbGraph } from '../sync/extras';

interface Props {
  cards: Map<string, NoteCard>;
  /** 이 노트 주변부터 보여준다 */
  center?: string;
  onOpen: (path: string) => void;
  onBack: () => void;
  /** AI 그래프 (있으면 "주제·사람 포함" 버튼) */
  kbGraph?: KbGraph | null;
  /** 태그·사람·개체 노드를 눌렀을 때 */
  onTopic?: (node: { kind: string; label: string }) => void;
}

interface View {
  tx: number;
  ty: number;
  s: number;
}

const radius = (n: GraphNode) => 5 + Math.sqrt(n.degree) * 2.5;
const PAD = 60;
const KIND_LABEL: Record<string, string> = { tag: '태그', person: '사람', entity: '개체', project: '프로젝트' };

export function GraphView({ cards, center, onOpen, onBack, kbGraph, onTopic }: Props) {
  const hasCenter = !!center && cards.has(center);
  const [scope, setScope] = useState<'local' | 'all'>(hasCenter ? 'local' : 'all');
  const [depth, setDepth] = useState(1);
  const [hideOrphans, setHideOrphans] = useState(false);
  const [withTopics, setWithTopics] = useState(false);
  const extra = withTopics && kbGraph ? kbGraph : undefined;
  const local = scope === 'local' && hasCenter;

  const graph = useMemo(
    () => buildGraph(cards, local ? { center, depth, extra } : { hideOrphans, extra }),
    [cards, local, center, depth, hideOrphans, extra],
  );
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const neighbors = useMemo(() => {
    const s = new Set<string>();
    for (const e of graph.edges) {
      if (e.source === center) s.add(e.target);
      if (e.target === center) s.add(e.source);
    }
    return s;
  }, [graph, center]);

  // ---------- 화면 맞춤, 이동, 확대 ----------
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ tx: 0, ty: 0, s: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const apply = (v: View) => {
    viewRef.current = v;
    setView(v);
  };

  const fit = () => {
    const el = svgRef.current;
    if (!el || !graph.nodes.length) return;
    const { width, height } = el.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of graph.nodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
    const s = Math.min((width - PAD * 2) / (maxX - minX || 1), (height - PAD * 2) / (maxY - minY || 1), 2);
    apply({ s, tx: width / 2 - ((minX + maxX) / 2) * s, ty: height / 2 - ((minY + maxY) / 2) * s });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(fit, [graph]);

  const zoomAt = (px: number, py: number, factor: number) => {
    const v = viewRef.current;
    const s = Math.min(8, Math.max(0.05, v.s * factor));
    const f = s / v.s;
    apply({ s, tx: px - (px - v.tx) * f, ty: py - (py - v.ty) * f });
  };

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const tap = useRef<{ id?: string; x: number; y: number; moved: boolean } | null>(null);

  const local2 = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    svgRef.current?.setPointerCapture(e.pointerId);
    const p = local2(e);
    pointers.current.set(e.pointerId, p);
    const id = (e.target as Element).closest('[data-id]')?.getAttribute('data-id') ?? undefined;
    tap.current = pointers.current.size === 1 ? { id, ...p, moved: false } : null;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const p = local2(e);
    if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) > 6) tap.current.moved = true;
    if (pointers.current.size === 1) {
      const v = viewRef.current;
      apply({ ...v, tx: v.tx + p.x - prev.x, ty: v.ty + p.y - prev.y });
    } else if (pointers.current.size === 2) {
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 0) zoomAt((p.x + other.x) / 2, (p.y + other.y) / 2, after / before);
    }
    pointers.current.set(e.pointerId, p);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    const t = tap.current;
    tap.current = null;
    if (t && !t.moved && t.id) {
      const n = byId.get(t.id);
      if (n?.kind) onTopic?.({ kind: n.kind, label: n.label });
      else onOpen(t.id);
    }
  };

  const showLabels = graph.nodes.length <= 40 || view.s >= 1.2;

  return (
    <div className="panel graph-panel">
      <header className="bar">
        <button className="icon-btn" onClick={onBack} aria-label="뒤로">
          <Icon name="back" size={26} />
        </button>
        <h1 className="bar-title">{local ? `${cards.get(center!)!.title} 주변` : '전체 그래프'}</h1>
        <button className="icon-btn text" onClick={fit}>
          맞춤
        </button>
      </header>
      <div className="toolbar">
        {hasCenter && (
          <>
            <button className={local ? 'on' : ''} onClick={() => setScope('local')}>
              이 노트 주변
            </button>
            <button className={!local ? 'on' : ''} onClick={() => setScope('all')}>
              전체
            </button>
          </>
        )}
        {local ? (
          <button onClick={() => setDepth(depth === 1 ? 2 : 1)}>{depth}단계 연결</button>
        ) : (
          <button className={hideOrphans ? 'on' : ''} onClick={() => setHideOrphans(!hideOrphans)}>
            연결 없는 노트 숨기기
          </button>
        )}
        {kbGraph && (
          <button className={withTopics ? 'on' : ''} onClick={() => setWithTopics(!withTopics)} title="AI가 정리한 태그·사람·회사·프로젝트도 점으로 보입니다">
            주제·사람 포함
          </button>
        )}
      </div>
      <div className="graph-body">
        <svg
          ref={svgRef}
          className="graph-svg"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <g transform={`translate(${view.tx},${view.ty}) scale(${view.s})`}>
            {graph.edges.map((e) => {
              const a = byId.get(e.source)!;
              const b = byId.get(e.target)!;
              const hl = local && (e.source === center || e.target === center);
              return (
                <line
                  key={`${e.source}\n${e.target}`}
                  className={hl ? 'edge hl' : 'edge'}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {graph.nodes.map((n) => {
              const r = radius(n);
              const isCenter = n.id === center;
              const cls = (isCenter ? 'node center' : neighbors.has(n.id) ? 'node near' : 'node') + (n.kind ? ` topic ${n.kind}` : '');
              return (
                <g key={n.id} data-id={n.id} className={cls} transform={`translate(${n.x},${n.y})`}>
                  <circle r={r} vectorEffect="non-scaling-stroke" />
                  {(showLabels || isCenter) && (
                    <text y={r + 13 / view.s} fontSize={12 / view.s}>
                      {n.label}
                    </text>
                  )}
                  <title>{cards.get(n.id)?.path ?? `${KIND_LABEL[n.kind ?? 'tag']}: ${n.label}`}</title>
                </g>
              );
            })}
          </g>
        </svg>
        {!graph.nodes.length && <p className="graph-empty muted">표시할 노트가 없습니다.</p>}
        {graph.nodes.length > 0 && !graph.edges.length && (
          <p className="graph-empty muted">
            아직 연결이 없습니다. 노트에 [[다른 노트 제목]]을 쓰면 선으로 이어집니다.
          </p>
        )}
        <div className="graph-info">
          노트 {graph.nodes.length} · 연결 {graph.edges.length}
        </div>
      </div>
    </div>
  );
}
