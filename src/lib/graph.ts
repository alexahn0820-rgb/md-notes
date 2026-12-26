import type { NoteCard } from './cards';

export interface GraphNode {
  id: string;
  label: string;
  /** 연결 수 (크기 표시용) */
  degree: number;
  /** 노트가 아니면 종류 (AI 그래프의 태그·사람·개체·프로젝트) */
  kind?: 'tag' | 'person' | 'entity' | 'project';
  x: number;
  y: number;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  /** 이 노트 주변만 (없으면 전체) */
  center?: string;
  /** center에서 몇 단계까지 (기본 1) */
  depth?: number;
  /** 연결이 하나도 없는 노트 숨기기 */
  hideOrphans?: boolean;
  /** AI 그래프(kb/graph.json)의 태그·사람·개체·프로젝트 노드와 연결 */
  extra?: {
    nodes: { id: string; kind: string; title: string }[];
    edges: { from: string; to: string }[];
  };
}

/** 노트 카드의 링크로 방향 없는 그래프를 만든다 (A→B, B→A는 선 하나) */
export function buildGraph(cards: Map<string, NoteCard>, opts: GraphOptions = {}): Graph {
  const adj = new Map<string, Set<string>>();
  for (const id of cards.keys()) adj.set(id, new Set());
  const extraNodes = new Map<string, { kind: GraphNode['kind']; title: string }>();
  for (const n of opts.extra?.nodes ?? []) {
    if (n.kind === 'note' || adj.has(n.id)) continue;
    extraNodes.set(n.id, { kind: n.kind as GraphNode['kind'], title: n.title });
  }
  for (const e of opts.extra?.edges ?? []) {
    // 노트 ↔ 주제 연결만 (노트끼리 링크는 이미 카드에서 알고 있다)
    const [note, topic] = cards.has(e.from) && extraNodes.has(e.to) ? [e.from, e.to] : cards.has(e.to) && extraNodes.has(e.from) ? [e.to, e.from] : [];
    if (!note || !topic) continue;
    if (!adj.has(topic)) adj.set(topic, new Set());
    adj.get(note)!.add(topic);
    adj.get(topic)!.add(note);
  }
  for (const card of cards.values()) {
    for (const to of card.links) {
      if (!adj.has(to) || to === card.path) continue;
      adj.get(card.path)!.add(to);
      adj.get(to)!.add(card.path);
    }
  }

  let ids: Set<string>;
  if (opts.center && adj.has(opts.center)) {
    ids = new Set([opts.center]);
    let frontier = [opts.center];
    for (let d = 0; d < (opts.depth ?? 1); d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const nb of adj.get(id)!) {
          if (!ids.has(nb)) {
            ids.add(nb);
            next.push(nb);
          }
        }
      }
      frontier = next;
    }
  } else {
    ids = new Set([...adj.keys()].filter((id) => !opts.hideOrphans || adj.get(id)!.size > 0));
  }

  const edges: GraphEdge[] = [];
  const nodes: GraphNode[] = [];
  for (const id of [...ids].sort()) {
    let degree = 0;
    for (const nb of adj.get(id)!) {
      if (!ids.has(nb)) continue;
      degree++;
      if (id < nb) edges.push({ source: id, target: nb });
    }
    const ex = extraNodes.get(id);
    nodes.push(ex ? { id, label: ex.title, degree, kind: ex.kind, x: 0, y: 0 } : { id, label: cards.get(id)!.title, degree, x: 0, y: 0 });
  }
  layoutGraph(nodes, edges);
  return { nodes, edges };
}

/**
 * 힘 기반 배치(Fruchterman–Reingold). 모든 노드는 서로 밀어내고, 연결된 노드는 당긴다.
 * 시작 위치가 고정(나선형)이라 같은 그래프는 항상 같은 모양으로 그려진다.
 */
export function layoutGraph(nodes: GraphNode[], edges: GraphEdge[], iterations?: number): void {
  const n = nodes.length;
  if (!n) return;
  const size = Math.max(300, Math.sqrt(n) * 120);
  const k = (size / Math.sqrt(n)) * 0.7;
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = (size / 2) * Math.sqrt((i + 0.5) / n);
    const a = i * 2.399963; // 황금각
    xs[i] = r * Math.cos(a);
    ys[i] = r * Math.sin(a);
  }
  const links = edges.map((e) => [index.get(e.source)!, index.get(e.target)!] as const);
  const iters = iterations ?? (n <= 150 ? 300 : n <= 600 ? 120 : 60);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  let temp = size / 8;
  const cool = temp / (iters + 1);

  for (let it = 0; it < iters; it++) {
    dx.fill(0);
    dy.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ddx = xs[i] - xs[j];
        let ddy = ys[i] - ys[j];
        let d2 = ddx * ddx + ddy * ddy;
        if (d2 < 0.01) {
          ddx = 0.1 * ((i % 3) - 1 || 1);
          ddy = 0.1;
          d2 = ddx * ddx + ddy * ddy;
        }
        const f = (k * k) / d2; // (k²/d) / d
        dx[i] += ddx * f;
        dy[i] += ddy * f;
        dx[j] -= ddx * f;
        dy[j] -= ddy * f;
      }
    }
    for (const [a, b] of links) {
      const ddx = xs[a] - xs[b];
      const ddy = ys[a] - ys[b];
      const d = Math.sqrt(ddx * ddx + ddy * ddy) || 0.01;
      const f = d / k; // (d²/k) / d
      dx[a] -= ddx * f;
      dy[a] -= ddy * f;
      dx[b] += ddx * f;
      dy[b] += ddy * f;
    }
    for (let i = 0; i < n; i++) {
      // 떨어진 덩어리가 멀리 흩어지지 않게 가운데로 약하게 당긴다
      dx[i] -= xs[i] * 0.05;
      dy[i] -= ys[i] * 0.05;
      const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
      const step = Math.min(len, temp);
      xs[i] += (dx[i] / len) * step;
      ys[i] += (dy[i] / len) * step;
    }
    temp = Math.max(temp - cool, size / 400);
  }
  for (let i = 0; i < n; i++) {
    nodes[i].x = xs[i];
    nodes[i].y = ys[i];
  }
}
