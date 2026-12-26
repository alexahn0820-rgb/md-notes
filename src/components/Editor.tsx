import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, placeholder, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { cursorCharLeft, cursorCharRight, defaultKeymap, history, historyKeymap, indentLess, indentMore, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { livePreview } from './livePreview';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';

import { NEW_TABLE, cellIndexAt, cellStart, editTable, findTable, type TableOp } from '../lib/table';

const External = Annotation.define<boolean>();

export interface LinkOption {
  label: string;
  detail?: string;
}

export interface EditorHandle {
  /** 선택 영역을 before/after로 감싸거나, 줄 앞에 prefix를 넣는다 */
  wrap(before: string, after: string): void;
  linePrefix(prefix: string): void;
  focus(): void;
  /** 해당 줄(0부터)로 커서를 옮기고 보이게 한다 */
  gotoLine(line: number): void;
  /** 커서 위치에 글자 넣기 */
  insert(text: string): void;
  /** 선택한 글자 (없으면 빈 문자열) */
  selection(): string;
  /** 선택한 부분을 바꾸기 */
  replaceSelection(text: string): void;
  /** 휴대폰 도구줄 동작 */
  command(name: 'indent' | 'outdent' | 'undo' | 'redo' | 'left' | 'right' | 'task'): void;
  /** 키보드 내리기 */
  blur(): void;
  /** 표 넣기, 또는 커서가 있는 표에 행·열 추가·삭제, 줄 맞춤 */
  table(op: TableOp | 'insert'): void;
}

interface Props {
  docKey: string;
  value: string;
  onChange: (value: string) => void;
  linkOptions: () => LinkOption[];
  autoFocus?: boolean;
  /** 이미지를 붙여넣거나 끌어다 놓았을 때 */
  onFiles?: (files: File[]) => void;
  /** 편집기에 커서가 들어가거나 나갈 때 (휴대폰 도구줄) */
  onFocusChange?: (focused: boolean) => void;
  /** 커서가 표 안에 들어가거나 나올 때 (표 도구 버튼) */
  onTableChange?: (inTable: boolean) => void;
  /** 실시간 미리보기 (커서 없는 줄을 꾸민 모양으로) */
  live?: boolean;
}

/** 커서가 있는 표의 줄 범위 (0부터, 끝은 포함 안 함). 근처 줄만 본다 */
function tableAt(state: EditorState): { start: number; end: number } | null {
  const doc = state.doc;
  const n = doc.lineAt(state.selection.main.head).number;
  if (!doc.line(n).text.trim().startsWith('|')) return null;
  let a = n;
  while (a > 1 && doc.line(a - 1).text.trim().startsWith('|')) a--;
  let b = n;
  while (b < doc.lines && doc.line(b + 1).text.trim().startsWith('|')) b++;
  const lines: string[] = [];
  for (let i = a; i <= b; i++) lines.push(doc.line(i).text);
  const t = findTable(lines, n - a);
  return t ? { start: a - 1 + t.start, end: a - 1 + t.end } : null;
}

/** 할 일 줄 만들기·체크·해제: 일반 줄 → "- [ ] ", "- [ ]" ↔ "- [x]" */
function toggleTask(view: EditorView) {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const m = /^(\s*)([-*+] )?(\[[ xX]\] )?/.exec(line.text)!;
  const [all, indent, bullet, box] = m;
  let insert: string;
  if (box) insert = indent + bullet + (box[1] === ' ' ? '[x] ' : '[ ] ');
  else insert = indent + (bullet ?? '- ') + '[ ] ';
  const delta = insert.length - all.length;
  const head = view.state.selection.main.head;
  view.dispatch({
    changes: { from: line.from, to: line.from + all.length, insert },
    selection: { anchor: Math.max(line.from + insert.length, head + delta) },
  });
}

function wikiCompletion(getOptions: () => LinkOption[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\[\[[^[\]\n|#]*$/);
    if (!m) return null;
    const from = m.from + 2;
    return {
      from,
      validFor: /^[^[\]\n|#]*$/,
      options: getOptions().map((o) => ({
        label: o.label,
        detail: o.detail,
        apply: (view, _c, f, to) => {
          const closed = view.state.sliceDoc(to, to + 2) === ']]';
          const insert = closed ? o.label : o.label + ']]';
          view.dispatch({
            changes: { from: f, to, insert },
            selection: { anchor: f + insert.length + (closed ? 2 : 0) },
          });
        },
      })),
    };
  };
}

const fmLine = Decoration.line({ class: 'cm-frontmatter' });

/** 맨 위 속성 영역(--- … ---)을 흐린 글씨로. 마크다운 제목 밑줄 규칙에 걸리지 않게 */
const frontmatterStyle = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const b = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      if (doc.lines < 2 || doc.line(1).text.trim() !== '---') return b.finish();
      for (let i = 2; i <= Math.min(doc.lines, 200); i++) {
        if (doc.line(i).text.trim() === '---') {
          for (let k = 1; k <= i; k++) b.add(doc.line(k).from, doc.line(k).from, fmLine);
          break;
        }
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '16px', backgroundColor: 'transparent', color: 'var(--fg)' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.65', overflow: 'auto' },
  '.cm-content': { padding: '16px 16px 40vh', caretColor: 'var(--accent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-placeholder': { color: 'var(--muted)' },
  '.cm-tooltip-autocomplete': {
    background: 'var(--panel)',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul > li': { padding: '6px 10px !important' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--accent)', color: '#fff' },
});

export const Editor = forwardRef<EditorHandle, Props>(function Editor(
  { docKey, value, onChange, linkOptions, autoFocus, onFiles, onFocusChange, onTableChange, live },
  ref,
) {
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  const onFocusRef = useRef(onFocusChange);
  onFocusRef.current = onFocusChange;
  const onTableRef = useRef(onTableChange);
  onTableRef.current = onTableChange;
  const inTableRef = useRef(false);
  const liveSlot = useRef(new Compartment());
  const liveRef = useRef(live);
  useEffect(() => {
    if (liveRef.current === live) return;
    liveRef.current = live;
    viewRef.current?.dispatch({ effects: liveSlot.current.reconfigure(live ? livePreview : []) });
  }, [live]);
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const optionsRef = useRef(linkOptions);
  optionsRef.current = linkOptions;

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          closeBrackets(),
          markdown({ base: markdownLanguage }),
          liveSlot.current.of(live ? livePreview : []),
          frontmatterStyle,
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          placeholder('여기에 마크다운으로 작성하세요. [[ 를 입력하면 링크를 고를 수 있어요.'),
          autocompletion({ override: [wikiCompletion(() => optionsRef.current())], activateOnTyping: true }),
          keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ autocapitalize: 'sentences', spellcheck: 'false' }),
          theme,
          EditorView.domEventHandlers({
            paste(e) {
              const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
              if (!files.length || !onFilesRef.current) return false;
              e.preventDefault();
              onFilesRef.current(files);
              return true;
            },
            drop(e) {
              const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
              if (!files.length || !onFilesRef.current) return false;
              e.preventDefault();
              onFilesRef.current(files);
              return true;
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.focusChanged) onFocusRef.current?.(u.view.hasFocus);
            if (u.selectionSet || u.docChanged) {
              const t = tableAt(u.state) !== null;
              if (t !== inTableRef.current) {
                inTableRef.current = t;
                onTableRef.current?.(t);
              }
            }
            if (u.docChanged && !u.transactions.some((t) => t.annotation(External))) {
              onChangeRef.current(u.state.doc.toString());
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (autoFocus) {
      // 빠른 메모: 커서를 본문 끝에 두고 바로 입력
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    }
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 노트가 바뀔 때만 편집기를 새로 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  // 동기화 등으로 바뀐 내용을 반영. 한글 조합 중에는 절대 덮어쓰지 않는다
  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.composing) return;
    const cur = view.state.doc.toString();
    if (cur === value) return;
    // 바뀐 가운데 부분만 고쳐서 커서 위치가 튀지 않게 한다
    let start = 0;
    const max = Math.min(cur.length, value.length);
    while (start < max && cur[start] === value[start]) start++;
    let end = 0;
    while (end < max - start && cur[cur.length - 1 - end] === value[value.length - 1 - end]) end++;
    view.dispatch({
      changes: { from: start, to: cur.length - end, insert: value.slice(start, value.length - end) },
      annotations: [External.of(true)],
    });
  }, [value]);

  useImperativeHandle(ref, () => ({
    wrap(before, after) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const sel = view.state.sliceDoc(from, to);
      view.dispatch({
        changes: { from, to, insert: before + sel + after },
        selection: sel ? { anchor: from + before.length, head: from + before.length + sel.length } : { anchor: from + before.length },
      });
      view.focus();
    },
    linePrefix(prefix) {
      const view = viewRef.current;
      if (!view) return;
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      if (line.text.startsWith(prefix)) {
        view.dispatch({ changes: { from: line.from, to: line.from + prefix.length, insert: '' } });
      } else {
        view.dispatch({ changes: { from: line.from, insert: prefix } });
      }
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
    gotoLine(line) {
      const view = viewRef.current;
      if (!view) return;
      const l = view.state.doc.line(Math.min(Math.max(line + 1, 1), view.state.doc.lines));
      view.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'start', yMargin: 40 }) });
      view.focus();
    },
    insert(text) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
      view.focus();
    },
    selection() {
      const view = viewRef.current;
      if (!view) return '';
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
    command(name) {
      const view = viewRef.current;
      if (!view) return;
      if (name === 'task') toggleTask(view);
      else ({ indent: indentMore, outdent: indentLess, undo, redo, left: cursorCharLeft, right: cursorCharRight })[name](view);
      view.focus();
    },
    blur() {
      viewRef.current?.contentDOM.blur();
    },
    table(op) {
      const view = viewRef.current;
      if (!view) return;
      const state = view.state;
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      if (op === 'insert') {
        const before = line.text.trim() ? '\n\n' : line.number > 1 && state.doc.line(line.number - 1).text.trim() ? '\n' : '';
        const insert = before + NEW_TABLE;
        const from = line.text.trim() ? line.to : line.from;
        // 커서는 첫 머리칸 ("항목")을 선택해 바로 고쳐 쓰게
        const start = from + before.length + 2;
        view.dispatch({ changes: { from, to: line.text.trim() ? line.to : line.to, insert }, selection: { anchor: start, head: start + 2 } });
        view.focus();
        return;
      }
      const t = tableAt(state);
      if (!t) return;
      const lines = [];
      for (let n = t.start; n < t.end; n++) lines.push(state.doc.line(n + 1).text);
      const r = editTable(lines, line.number - 1 - t.start, cellIndexAt(line.text, head - line.from), op);
      const from = state.doc.line(t.start + 1).from;
      const to = state.doc.line(t.end).to;
      const text = r.lines.join('\n');
      let anchor = from;
      for (let i = 0; i < r.row; i++) anchor += r.lines[i].length + 1;
      anchor += cellStart(r.lines[r.row], r.col);
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor } });
      view.focus();
    },
    replaceSelection(text) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
    },
  }));

  return <div className="editor" ref={host} />;
});
