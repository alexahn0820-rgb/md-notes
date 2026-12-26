import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { parseLinkTarget } from './links';
import { headingId } from './outline';
import { splitFrontmatter } from './frontmatter';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

import { isImagePath } from './paths';
export { isImagePath };

export interface RenderContext {
  /** [[링크]] 대상이 있는지 */
  exists: (target: string) => boolean;
  /** ![[노트]] 끼워 넣기용: 대상 노트의 제목과 내용 */
  embed?: (target: string) => { title: string; content: string } | undefined;
}

let ctx: RenderContext = { exists: () => true };
let depth = 0;

const wikilink: TokenizerAndRendererExtension = {
  name: 'wikilink',
  level: 'inline',
  start(src) {
    const i = src.indexOf('[[');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^\[\[([^[\]\n]+?)\]\]/.exec(src);
    if (m) return { type: 'wikilink', raw: m[0], inner: m[1] };
    return undefined;
  },
  renderer(token) {
    const inner = token.inner as string;
    const bar = inner.indexOf('|');
    const targetPart = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
    const target = parseLinkTarget(inner);
    const hash = targetPart.indexOf('#');
    const heading = hash >= 0 ? targetPart.slice(hash + 1).trim() : '';
    const label = (bar >= 0 ? inner.slice(bar + 1) : targetPart).trim();
    // [[#제목]]: 같은 노트 안의 제목
    if (!target && heading) {
      return `<a href="#" class="wikilink" data-heading="${esc(headingId(heading))}">${esc(label)}</a>`;
    }
    const cls = ctx.exists(target) ? 'wikilink' : 'wikilink missing';
    const h = heading ? ` data-heading="${esc(headingId(heading))}"` : '';
    return `<a href="#" class="${cls}" data-target="${esc(target)}"${h}>${esc(label)}</a>`;
  },
};

function renderEmbed(inner: string, block: boolean): string {
  const bar = inner.indexOf('|');
  const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const label = bar >= 0 ? inner.slice(bar + 1).trim() : '';
  if (isImagePath(target)) {
    // 이미지 첨부: 실제 주소는 보기 화면이 기기 저장소에서 찾아 넣는다
    const width = /^\d+$/.test(label) ? ` width="${label}"` : '';
    const img = `<img class="attachment" data-attachment="${esc(target)}" alt="${esc(/^\d+$/.test(label) ? '' : label)}"${width}>`;
    return block ? `<p>${img}</p>` : img;
  }
  const name = parseLinkTarget(target);
  const found = depth === 0 ? ctx.embed?.(name) : undefined;
  if (!found) {
    const cls = ctx.exists(name) ? 'wikilink' : 'wikilink missing';
    const a = `<a href="#" class="${cls}" data-target="${esc(name)}">${esc(label || target)}</a>`;
    return block ? `<p>${a}</p>` : a;
  }
  // 끼워 넣은 노트 안의 끼워 넣기는 다시 펼치지 않는다 (무한 반복 방지)
  depth++;
  try {
    const inner = marked.parse(splitFrontmatter(found.content).body, { async: false }) as string;
    return (
      `<div class="embed"><a href="#" class="embed-title wikilink" data-target="${esc(name)}">${esc(found.title)}</a>` +
      `<div class="embed-body">${inner}</div></div>`
    );
  } finally {
    depth--;
  }
}

const embedBlock: TokenizerAndRendererExtension = {
  name: 'embedBlock',
  level: 'block',
  start(src) {
    const i = src.indexOf('![[');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^!\[\[([^[\]\n]+?)\]\][ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: 'embedBlock', raw: m[0], inner: m[1] };
    return undefined;
  },
  renderer(token) {
    return renderEmbed(token.inner as string, true);
  },
};

const embedInline: TokenizerAndRendererExtension = {
  name: 'embedInline',
  level: 'inline',
  start(src) {
    const i = src.indexOf('![[');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^!\[\[([^[\]\n]+?)\]\]/.exec(src);
    if (m) return { type: 'embedInline', raw: m[0], inner: m[1] };
    return undefined;
  },
  renderer(token) {
    return renderEmbed(token.inner as string, false);
  },
};

// 수식: $$ … $$ (블록), $ … $ (글 안). 실제 그리기는 보기 화면이 KaTeX를 받아서 한다
const mathBlock: TokenizerAndRendererExtension = {
  name: 'mathBlock',
  level: 'block',
  start(src) {
    const i = src.indexOf('$$');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: 'mathBlock', raw: m[0], tex: m[1].trim() };
    return undefined;
  },
  renderer(token) {
    const tex = esc(token.tex as string);
    return `<div class="math math-block" data-tex="${tex}">${tex}</div>\n`;
  },
};

const mathInline: TokenizerAndRendererExtension = {
  name: 'mathInline',
  level: 'inline',
  start(src) {
    const i = src.indexOf('$');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    // "$5와 $10"처럼 돈 표기는 수식이 아니다: 여는 $ 뒤, 닫는 $ 앞에 공백이 없고 닫는 $ 뒤에 숫자가 없어야 한다
    const m = /^\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    if (m) return { type: 'mathInline', raw: m[0], tex: m[1] };
    return undefined;
  },
  renderer(token) {
    const tex = esc(token.tex as string);
    return `<span class="math math-inline" data-tex="${tex}">${tex}</span>`;
  },
};

const CALLOUT_TITLES: Record<string, string> = {
  note: '노트', info: '정보', tip: '팁', important: '중요', warning: '주의', caution: '주의',
  danger: '위험', question: '질문', todo: '할 일', success: '완료', quote: '인용', example: '예시',
};

const marked = new Marked({
  gfm: true,
  breaks: true,
  extensions: [embedBlock, embedInline, wikilink, mathBlock, mathInline],
  renderer: {
    heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, { tokens, depth: level, text }: Tokens.Heading) {
      return `<h${level} id="${esc(headingId(text))}">${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    blockquote(this: { parser: { parse: (t: Tokens.Generic[]) => string } }, { tokens }: Tokens.Blockquote) {
      const body = this.parser.parse(tokens);
      // > [!note] 제목  → 콜아웃 상자
      const m = /^<p>\[!([a-zA-Z]+)\]([+-]?)[ \t]*([^\n<]*)(?:<br>\n?|\n)?/.exec(body);
      if (!m) return `<blockquote>\n${body}</blockquote>\n`;
      const kind = m[1].toLowerCase();
      const title = m[3].trim() || CALLOUT_TITLES[kind] || kind;
      let rest = body.slice(m[0].length);
      rest = rest.startsWith('</p>') ? rest.slice(4) : `<p>${rest}`;
      return `<div class="callout callout-${esc(kind)}"><div class="callout-title">${esc(title)}</div>${rest}</div>\n`;
    },
  },
});

/** 마크다운 → HTML (sanitize 전. 테스트용) */
export function renderMarkdownRaw(md: string, context: RenderContext | ((target: string) => boolean)): string {
  ctx = typeof context === 'function' ? { exists: context } : context;
  return marked.parse(md, { async: false }) as string;
}

/** 마크다운 → 안전한(sanitize된) HTML */
export function renderMarkdown(md: string, context: RenderContext | ((target: string) => boolean)): string {
  return DOMPurify.sanitize(renderMarkdownRaw(md, context));
}
