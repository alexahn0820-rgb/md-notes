import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Annotation, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';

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
}

interface Props {
  docKey: string;
  value: string;
  onChange: (value: string) => void;
  linkOptions: () => LinkOption[];
  autoFocus?: boolean;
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
  { docKey, value, onChange, linkOptions, autoFocus },
  ref,
) {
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
          markdown(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          placeholder('여기에 마크다운으로 작성하세요. [[ 를 입력하면 링크를 고를 수 있어요.'),
          autocompletion({ override: [wikiCompletion(() => optionsRef.current())], activateOnTyping: true }),
          keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ autocapitalize: 'sentences', spellcheck: 'false' }),
          theme,
          EditorView.updateListener.of((u) => {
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
    view.dispatch({
      changes: { from: 0, to: cur.length, insert: value },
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
  }));

  return <div className="editor" ref={host} />;
});
