import { useMemo } from 'react';
import { renderMarkdown } from '../lib/markdown';
import { displayDate, splitFrontmatter } from '../lib/frontmatter';

interface Props {
  content: string;
  exists: (target: string) => boolean;
  onLink: (target: string) => void;
}

export function Preview({ content, exists, onLink }: Props) {
  const { meta, body } = useMemo(() => splitFrontmatter(content), [content]);
  const html = useMemo(() => renderMarkdown(body, exists), [body, exists]);
  return (
    <div
      className="preview"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        if (!a) return;
        const target = a.getAttribute('data-target');
        if (target !== null) {
          e.preventDefault();
          onLink(target);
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
