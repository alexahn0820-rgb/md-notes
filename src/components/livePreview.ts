import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/**
 * 실시간 미리보기: 커서가 없는 줄은 마크다운 기호를 숨기고 꾸민 모양으로 보여 준다.
 * 커서(또는 선택)가 있는 줄은 원문 그대로라 기호를 바로 고칠 수 있다.
 * 문서 내용은 바꾸지 않고 보이는 모양만 바꾼다.
 */

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });
const line = (cls: string) => Decoration.line({ class: cls });

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) {
    super();
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked && o.pos === this.pos;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.className = 'cm-lp-task';
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      // "[ ]" ↔ "[x]" 가운데 글자만 바꾼다
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-lp-bullet';
    s.textContent = '•';
    return s;
  }
}
const bullet = Decoration.replace({ widget: new BulletWidget() });

/** 커서·선택이 닿은 줄 번호 */
function activeLines(state: EditorState): Set<number> {
  const s = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) s.add(n);
  }
  return s;
}

/** 맨 위 속성 블록이 끝나는 위치 (없으면 0) */
function frontmatterEnd(state: EditorState): number {
  const doc = state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== '---') return 0;
  for (let i = 2; i <= Math.min(doc.lines, 200); i++) if (doc.line(i).text.trim() === '---') return doc.line(i).to;
  return 0;
}

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(state);
  const fmEnd = frontmatterEnd(state);
  const out: Range<Decoration>[] = [];
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        if (node.to <= fmEnd) return node.name === 'Document' ? undefined : false;
        const name = node.name;
        // 코드 블록 안은 건드리지 않는다
        if (name === 'FencedCode' || name === 'CodeBlock' || name === 'HTMLBlock') return false;

        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          out.push(line(`cm-lp-h cm-lp-h${heading[1]}`).range(state.doc.lineAt(node.from).from));
          return;
        }
        if (isActive(node.from)) return;

        switch (name) {
          case 'HeaderMark': {
            // "# " 까지 숨김
            const next = state.doc.sliceString(node.to, node.to + 1);
            out.push(hide.range(node.from, node.to + (next === ' ' ? 1 : 0)));
            break;
          }
          case 'EmphasisMark':
          case 'CodeMark':
          case 'StrikethroughMark':
            if (node.node.parent?.name !== 'FencedCode') out.push(hide.range(node.from, node.to));
            break;
          case 'Emphasis':
            out.push(mark('cm-lp-em').range(node.from, node.to));
            break;
          case 'StrongEmphasis':
            out.push(mark('cm-lp-strong').range(node.from, node.to));
            break;
          case 'Strikethrough':
            out.push(mark('cm-lp-strike').range(node.from, node.to));
            break;
          case 'InlineCode':
            out.push(mark('cm-lp-code').range(node.from, node.to));
            break;
          case 'Link': {
            // [글자](주소) → 글자만, 링크 색으로
            const marks = node.node.getChildren('LinkMark');
            const url = node.node.getChild('URL');
            if (marks.length >= 2 && state.doc.sliceString(node.from, node.from + 1) === '[') {
              out.push(hide.range(marks[0].from, marks[0].to));
              out.push(mark('cm-lp-link').range(marks[0].to, marks[1].from));
              out.push(hide.range(marks[1].from, node.to));
            } else if (url) out.push(mark('cm-lp-link').range(url.from, url.to));
            return false;
          }
          case 'QuoteMark': {
            const next = state.doc.sliceString(node.to, node.to + 1);
            out.push(hide.range(node.from, node.to + (next === ' ' ? 1 : 0)));
            out.push(line('cm-lp-quote').range(state.doc.lineAt(node.from).from));
            break;
          }
          case 'HorizontalRule':
            out.push(line('cm-lp-hr').range(state.doc.lineAt(node.from).from));
            out.push(hide.range(node.from, node.to));
            break;
          case 'ListMark': {
            const after = state.doc.sliceString(node.to, node.to + 5);
            const task = /^ \[([ xX])\]/.exec(after);
            const isBullet = /^[-*+]$/.test(state.doc.sliceString(node.from, node.to));
            if (task) {
              // "- [ ] " → 체크박스
              out.push(hide.range(node.from, node.to + 1));
              const box = node.to + 1;
              out.push(Decoration.replace({ widget: new CheckboxWidget(task[1] !== ' ', box) }).range(box, box + 3));
              if (task[1] !== ' ') out.push(line('cm-lp-done').range(state.doc.lineAt(node.from).from));
            } else if (isBullet) out.push(bullet.range(node.from, node.to));
            break;
          }
        }
        return undefined;
      },
    });

    // [[링크|별칭]] (마크다운 문법에 없어 글자로 찾는다)
    const text = state.doc.sliceString(from, to);
    for (const m of text.matchAll(/(!?)\[\[([^[\]\n|]+)(\|([^[\]\n]+))?\]\]/g)) {
      const start = from + m.index!;
      const end = start + m[0].length;
      if (start < fmEnd || isActive(start) || m[1]) continue;
      // 코드 안의 [[ ]]는 그대로
      const at = syntaxTree(state).resolveInner(start + 1, 1).name;
      if (/Code/.test(at)) continue;
      if (m[3]) {
        out.push(hide.range(start, start + 2 + m[2].length + 1));
        out.push(mark('cm-lp-wikilink').range(start + 2 + m[2].length + 1, end - 2));
      } else {
        out.push(hide.range(start, start + 2));
        out.push(mark('cm-lp-wikilink').range(start + 2, end - 2));
      }
      out.push(hide.range(end - 2, end));
    }
  }
  return Decoration.set(out, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = build(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
