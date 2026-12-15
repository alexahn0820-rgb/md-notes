import { Marked, type TokenizerAndRendererExtension } from 'marked';
import DOMPurify from 'dompurify';
import { parseLinkTarget } from './links';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let linkExists: (target: string) => boolean = () => true;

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
    const target = parseLinkTarget(inner);
    const bar = inner.indexOf('|');
    const label = (bar >= 0 ? inner.slice(bar + 1) : inner).trim();
    const cls = linkExists(target) ? 'wikilink' : 'wikilink missing';
    return `<a href="#" class="${cls}" data-target="${esc(target)}">${esc(label)}</a>`;
  },
};

const marked = new Marked({ gfm: true, breaks: true, extensions: [wikilink] });

/** 마크다운 → 안전한(sanitize된) HTML */
export function renderMarkdown(md: string, exists: (target: string) => boolean): string {
  linkExists = exists;
  const html = marked.parse(md, { async: false }) as string;
  return DOMPurify.sanitize(html);
}
