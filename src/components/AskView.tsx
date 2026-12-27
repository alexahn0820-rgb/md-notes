import { useMemo, useRef, useState } from 'react';
import type { NoteCard } from '../lib/cards';
import type { RenderContext } from '../lib/markdown';
import { ASK_MODEL, ASK_SYSTEM, buildContext, pickSources, type AskSource } from '../lib/ask';
import { Preview } from './Preview';
import { Icon } from './Icon';

export interface AskConfig {
  /** Anthropic API 키 (이 기기에만 저장) */
  key: string;
  model?: string;
}

export const ASK_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (기본, 가장 정확)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (절반 가격)' },
];

interface Item {
  q: string;
  answer: string;
  sources: AskSource[];
  state: 'running' | 'done' | 'error';
  note?: string;
  usage?: { input: number; output: number; model: string };
}

interface Props {
  notes: { path: string; content: string }[];
  cards: Map<string, NoteCard>;
  config: AskConfig | null;
  previewContext: RenderContext;
  onLink: (target: string) => void;
  onOpen: (path: string) => void;
  onSettings: () => void;
  onBack: () => void;
}

function explain(e: unknown): string {
  const err = e as { status?: number; message?: string; name?: string };
  if (err?.name === 'APIUserAbortError') return '중지했습니다.';
  if (err?.status === 401) return 'API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.';
  if (err?.status === 403) return '이 키로는 사용할 수 없습니다 (권한 없음).';
  if (err?.status === 429) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
  if (err?.status === 529 || err?.status === 503) return 'Claude 서버가 바쁩니다. 잠시 후 다시 시도하세요.';
  if (/credit balance/i.test(err?.message ?? '')) return 'Anthropic Console 계정의 크레딧이 부족합니다 (Console의 Billing에서 충전).';
  if (!navigator.onLine) return '인터넷에 연결되어 있지 않습니다.';
  return `오류: ${err?.message ?? String(e)}`;
}

export function AskView({ notes, cards, config, previewContext, onLink, onOpen, onSettings, onBack }: Props) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const abort = useRef<(() => void) | null>(null);
  const byPath = useMemo(() => new Map(notes.map((n) => [n.path, n])), [notes]);
  const running = items[0]?.state === 'running';

  const patch = (i: Partial<Item>) => setItems((xs) => [{ ...xs[0], ...i }, ...xs.slice(1)]);

  const ask = async () => {
    const question = q.trim();
    if (!question || !config?.key || running) return;
    const sources = pickSources(question, notes, cards);
    setItems((xs) => [{ q: question, answer: '', sources, state: 'running' }, ...xs]);
    setQ('');
    try {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      // 키는 이 기기에서 Anthropic API로만 직접 보낸다 (중간 서버 없음)
      const client = new Anthropic({ apiKey: config.key, dangerouslyAllowBrowser: true });
      const model = config.model || ASK_MODEL;
      const stream = client.beta.messages.stream({
        model,
        max_tokens: 8000,
        // 안전 분류기가 거절하면 서버가 다른 모델로 이어서 답하게 한다
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        system: ASK_SYSTEM,
        messages: [{ role: 'user', content: `${buildContext(sources, byPath, cards)}\n\n<question>\n${question}\n</question>` }],
      });
      abort.current = () => stream.abort();
      stream.on('text', (_delta, snapshot) => patch({ answer: snapshot }));
      const msg = await stream.finalMessage();
      const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const note =
        msg.stop_reason === 'refusal'
          ? '이 질문에는 답할 수 없다는 응답을 받았습니다.'
          : msg.stop_reason === 'max_tokens'
            ? '답이 길어 중간에 끊겼습니다.'
            : undefined;
      patch({ answer: text, state: msg.stop_reason === 'refusal' ? 'error' : 'done', note, usage: { input: msg.usage.input_tokens, output: msg.usage.output_tokens, model: msg.model } });
    } catch (e) {
      patch({ state: 'error', note: explain(e) });
    } finally {
      abort.current = null;
    }
  };

  return (
    <div className="panel side-panel ask-panel">
      <header className="bar">
        <button className="icon-btn" onClick={onBack} aria-label="뒤로">
          <Icon name="back" size={26} />
        </button>
        <h1 className="bar-title">AI에게 묻기</h1>
      </header>
      <div className="side-body">
        {!config?.key ? (
          <div className="ask-setup">
            <p>노트를 근거로 Claude가 답합니다. 본인의 Anthropic API 키가 필요합니다.</p>
            <ul className="muted small">
              <li>질문과 관련된 노트 몇 개만 골라 보냅니다. 속성에 <code>ai: false</code>가 있거나 <code>private/</code> 폴더에 있는 노트는 보내지 않습니다.</li>
              <li>API 사용료는 키를 만든 Anthropic Console 계정에 청구됩니다. 질문 한 번에 보내는 노트 양에 따라 대략 10~300원입니다 (Opus 기준, Sonnet은 절반). 답 아래에 쓴 토큰 수가 나옵니다.</li>
              <li>키는 이 기기에만 저장되고 GitHub 동기화·백업에 들어가지 않습니다.</li>
            </ul>
            <button className="btn primary" onClick={onSettings}>설정에서 API 키 넣기</button>
          </div>
        ) : (
          <>
            <form
              className="ask-form"
              onSubmit={(e) => {
                e.preventDefault();
                void ask();
              }}
            >
              <textarea
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void ask();
                  }
                }}
                placeholder="예: 김철수 부장과 단가 얘기는 어떻게 됐지?"
                rows={3}
              />
              <div className="row">
                {running ? (
                  <button type="button" className="btn" onClick={() => abort.current?.()}>중지</button>
                ) : (
                  <button type="submit" className="btn primary" disabled={!q.trim()}>묻기</button>
                )}
              </div>
            </form>
            {items.map((it, i) => (
              <section key={items.length - i} className="ask-item">
                <h3 className="ask-q">{it.q}</h3>
                {it.sources.length > 0 ? (
                  <div className="chips">
                    <span className="muted small">보낸 노트</span>
                    {it.sources.map((s) => (
                      <button key={s.path} className="chip" onClick={() => onOpen(s.path)}>{s.title}</button>
                    ))}
                  </div>
                ) : (
                  <p className="muted small">질문과 맞는 노트를 찾지 못해 노트 목록(제목·요약)만 보냈습니다.</p>
                )}
                {it.answer ? (
                  <div className="ask-answer">
                    <Preview content={it.answer} context={previewContext} onLink={(t) => onLink(t)} />
                  </div>
                ) : (
                  it.state === 'running' && <p className="muted">생각하는 중…</p>
                )}
                {it.note && <p className={it.state === 'error' ? 'err' : 'muted small'}>{it.note}</p>}
                {it.usage && (
                  <p className="muted small">
                    {it.usage.model} · 입력 {it.usage.input.toLocaleString()} · 출력 {it.usage.output.toLocaleString()} 토큰
                  </p>
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
