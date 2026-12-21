import { useEffect, useMemo, useRef } from 'react';
import { renderMarkdown, type RenderContext } from '../lib/markdown';
import { displayDate, splitFrontmatter } from '../lib/frontmatter';

interface Props {
  content: string;
  context: RenderContext;
  /** 다른 노트로 이동 (heading이 있으면 그 제목 위치) */
  onLink: (target: string, heading?: string) => void;
  /** 보기 화면의 n번째 체크박스를 눌렀을 때 */
  onToggleTask?: (index: number) => void;
  /** 첨부 파일 경로 → 보여 줄 주소 */
  loadAttachment?: (path: string) => Promise<string | undefined>;
  /** 열자마자 이 제목 위치로 */
  scrollTo?: string;
}

const isRelative = (src: string) => !!src && !/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(src);

export function Preview({ content, context, onLink, onToggleTask, loadAttachment, scrollTo }: Props) {
  const { meta, body } = useMemo(() => splitFrontmatter(content), [content]);
  const html = useMemo(() => renderMarkdown(body, context), [body, context]);
  const ref = useRef<HTMLDivElement>(null);

  // 체크박스를 누를 수 있게, 이미지는 기기 저장소에서
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => !b.closest('.embed'));
    boxes.forEach((b, i) => {
      b.disabled = !onToggleTask;
      b.dataset.task = String(i);
    });
    if (!loadAttachment) return;
    let alive = true;
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      const path = img.dataset.attachment ?? (isRelative(img.getAttribute('src') ?? '') ? decodeURI(img.getAttribute('src')!) : null);
      if (!path) continue;
      img.removeAttribute('src');
      img.classList.add('loading');
      void loadAttachment(path.replace(/^\.\//, '')).then((url) => {
        if (!alive) return;
        img.classList.remove('loading');
        if (url) img.src = url;
        else img.classList.add('broken');
      });
    }
    return () => {
      alive = false;
    };
  }, [html, onToggleTask, loadAttachment]);

  useEffect(() => {
    if (!scrollTo) return;
    const el = ref.current?.querySelector(`[id="${CSS.escape(scrollTo)}"]`);
    el?.scrollIntoView({ block: 'start' });
  }, [scrollTo, html]);

  return (
    <div
      className="preview"
      ref={ref}
      onClick={(e) => {
        const box = (e.target as HTMLElement).closest('input[data-task]') as HTMLInputElement | null;
        if (box && onToggleTask) {
          e.preventDefault();
          onToggleTask(Number(box.dataset.task));
          return;
        }
        const a = (e.target as HTMLElement).closest('a');
        if (!a) return;
        const target = a.getAttribute('data-target');
        const heading = a.getAttribute('data-heading') ?? undefined;
        if (target !== null) {
          e.preventDefault();
          onLink(target, heading);
        } else if (heading) {
          e.preventDefault();
          ref.current?.querySelector(`[id="${CSS.escape(heading)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } else if (a.href && /^https?:/.test(a.href)) {
          e.preventDefault();
          window.open(a.href, '_blank', 'noopener');
        }
      }}
    >
      {meta.created && <p className="note-meta">작성 {displayDate(meta.created)}</p>}
      {body.trim() ? (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="muted">내용이 없습니다. 편집 버튼을 눌러 작성하세요.</p>
      )}
    </div>
  );
}
