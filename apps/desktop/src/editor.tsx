/**
 * The editor: one file's text in CodeMirror. It saves with ⌘S, searches the file with ⌘F, and
 * follows the disk: a file changed underneath (by the agent, by git) is read again by itself
 * unless it holds changes not yet saved, in which case the person is asked which to keep.
 *
 * Beside the text it shows what git knows of the file: which commit each line comes from, and
 * which lines the branch has changed since it left the one it is compared with (the same one
 * the branch comparison uses, the repository's main branch unless another is chosen there).
 * Both are of the file as saved: an edit moves them with their lines, and saving reads them again.
 */
import { Button } from '@mail/t3chat/parts';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { openSearchPanel } from '@codemirror/search';
import { Compartment, EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField, type Extension, type StateEffectType, type Text } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { GitCompareIcon, HistoryIcon, UserIcon } from 'lucide-react';
import { type ReactElement, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { lineMarks, parseDiff, type LineMark } from './diff';
import { ago, isUntracked, status, type Based, type Blamed, type Patch } from './git';
import { call, reason } from './host';
import { fail } from './notice';
import { ProjectRoot, useProject } from './project';
import { pulse, usePulse } from './pulse';
import { keep, kept } from './store';
import { markDirty, tabs, takePlace, type Place } from './tabs';
import { showCommit, showFileHistory } from './trace';
import { basename } from './workspace';
import { Empty, IconButton } from './ui';

interface Contents {
  readonly text: string;
  readonly binary: boolean;
  readonly large: boolean;
  readonly size: number;
}

/** The editor's look, in the app's own colours. */
const look: Extension = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--desk-panel)', color: 'var(--desk-text)' },
  '.cm-scroller': { fontFamily: 'var(--desk-mono)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--desk-accent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--desk-accent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--desk-selection)' },
  '.cm-gutters': { backgroundColor: 'var(--desk-panel)', color: 'var(--desk-faint)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--desk-hover) 55%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--desk-text)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--desk-raised)', border: 'none', color: 'var(--desk-muted)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--desk-change) 35%, transparent)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--desk-accent) 60%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--desk-info) 22%, transparent)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--desk-info) 30%, transparent)', outline: 'none' },
  '.cm-panels': { backgroundColor: 'var(--desk-raised)', color: 'var(--desk-text)', borderColor: 'var(--desk-border)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--desk-border)' },
  '.cm-search': { fontFamily: 'var(--desk-sans)', fontSize: '12px', padding: '6px 8px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' },
  '.cm-textfield': { backgroundColor: 'var(--desk-bg)', border: '1px solid var(--desk-border)', borderRadius: '5px', color: 'var(--desk-text)', padding: '2px 6px', fontSize: '12px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--desk-panel)', border: '1px solid var(--desk-border)', borderRadius: '5px', color: 'var(--desk-text)', fontSize: '12px' },
  '.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '3px', color: 'var(--desk-muted)' },
  '.cm-tooltip': { backgroundColor: 'var(--desk-raised)', border: '1px solid var(--desk-border)', borderRadius: '6px', color: 'var(--desk-text)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--desk-accent)', color: 'var(--desk-accent-text)' },
  '.cm-marks .cm-gutterElement': { padding: '0' },
  '.cm-mark': { width: '8px', height: '100%', boxSizing: 'border-box', borderLeft: '3px solid transparent' },
  '.cm-mark[data-kind="add"]': { borderLeftColor: 'var(--desk-add)' },
  '.cm-mark[data-kind="change"]': { borderLeftColor: 'var(--desk-change)' },
  '.cm-mark[data-kind="gone"]': { borderLeft: 'none', borderTop: '2px solid var(--desk-remove)' },
  '.cm-blame .cm-gutterElement': { padding: '0' },
  '.cm-who': { width: '132px', height: '100%', boxSizing: 'border-box', padding: '0 8px', fontFamily: 'var(--desk-sans)', fontSize: '11px', color: 'var(--desk-faint)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer' },
  '.cm-who:hover': { color: 'var(--desk-text)' },
});

/** The mark beside a line the branch changed; what was there before is what a pointer resting on it is told. */
class Changed extends GutterMarker {
  constructor(private readonly kind: LineMark['kind'], private readonly was: string) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof Changed && other.kind === this.kind && other.was === this.was;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'cm-mark';
    element.dataset['kind'] = this.kind;
    if (this.was !== '') element.title = `${this.kind === 'gone' ? 'ここにあった行' : '変更前'}：\n${this.was}`;
    return element;
  }
}

/** Who a line comes from, written on the first line of each run from one commit; pressing it goes to the commit. */
class Who extends GutterMarker {
  constructor(private readonly text: string, private readonly title: string, readonly hash: string | null) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof Who && other.text === this.text && other.hash === this.hash;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'cm-who';
    element.textContent = this.text;
    element.title = this.title;
    return element;
  }
}

type Markers = RangeSet<GutterMarker>;

const setMarks: StateEffectType<Markers> = StateEffect.define<Markers>();
const setBlame: StateEffectType<Markers> = StateEffect.define<Markers>();

/** Markers that stay with their lines as the text is edited, until they are read again. */
const following = (replaced: StateEffectType<Markers>): StateField<Markers> =>
  StateField.define<Markers>({
    create: () => RangeSet.empty,
    update: (markers, transaction) => {
      for (const effect of transaction.effects) {
        if (effect.is(replaced)) return effect.value;
      }
      return transaction.docChanged ? markers.map(transaction.changes) : markers;
    },
  });

const marksField = following(setMarks);
const blameField = following(setBlame);

const marksGutter: Extension = [marksField, gutter({ class: 'cm-marks', markers: (view) => view.state.field(marksField) })];
const blameGutter: Extension = [
  blameField,
  gutter({
    class: 'cm-blame',
    markers: (view) => view.state.field(blameField),
    domEventHandlers: {
      click: (view, line) => {
        let hash: string | null = null;
        view.state.field(blameField).between(line.from, line.from, (_from, _to, marker) => {
          if (marker instanceof Who) hash = marker.hash;
        });
        if (hash === null) return false;
        showCommit(hash);
        return true;
      },
    },
  }),
];

/** Markers at the starts of the lines they are for, lines counted from 1 and given in order. */
const markersAt = (doc: Text, entries: ReadonlyArray<readonly [number, GutterMarker]>): Markers => {
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const [line, marker] of entries) {
    if (line < 1 || line > doc.lines) continue;
    const at = doc.line(line).from;
    builder.add(at, at, marker);
  }
  return builder.finish();
};

const NOBODY = /^0+$/u;

/** A marker for every line git knows the commit of; only the first of each run from one commit is written out. */
const blameMarkers = (doc: Text, blamed: Blamed): Markers =>
  markersAt(doc, blamed.lines.flatMap((index, line): Array<readonly [number, GutterMarker]> => {
    const commit = blamed.commits[index];
    if (!commit) return [];
    const first = line === 0 || blamed.lines[line - 1] !== index;
    if (NOBODY.test(commit.hash)) return [[line + 1, new Who(first ? 'まだコミットしていない' : '', 'まだコミットしていない行', null)]];
    return [[line + 1, new Who(first ? `${commit.author}・${ago(commit.time)}` : '', `${commit.hash.slice(0, 10)} ${commit.summary}\n${commit.author}・${new Date(commit.time * 1000).toLocaleString('ja-JP')}\nクリックで履歴のこのコミットへ`, commit.hash)]];
  }));

const colors: Extension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.comment, tags.meta], color: 'var(--desk-faint)', fontStyle: 'italic' },
    { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--desk-syn-keyword)' },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--desk-syn-string)' },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--desk-syn-number)' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--desk-syn-function)' },
    { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--desk-syn-type)' },
    { tag: [tags.propertyName, tags.attributeName], color: 'var(--desk-syn-property)' },
    { tag: [tags.tagName], color: 'var(--desk-syn-tag)' },
    { tag: [tags.heading], fontWeight: '700', color: 'var(--desk-text)' },
    { tag: [tags.link, tags.url], color: 'var(--desk-info)', textDecoration: 'underline' },
    { tag: [tags.emphasis], fontStyle: 'italic' },
    { tag: [tags.strong], fontWeight: '700' },
    { tag: [tags.invalid], color: 'var(--desk-remove)' },
  ]),
);

/** Shows a place in the file: its line in the middle of the view, the match in it selected. */
const reveal = (view: EditorView, place: Place): void => {
  const line = view.state.doc.line(Math.min(Math.max(1, place.line), view.state.doc.lines));
  const anchor = Math.min(line.to, line.from + (place.start ?? 0));
  const head = Math.min(line.to, line.from + (place.end ?? place.start ?? 0));
  view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  view.focus();
};

interface EditorProps {
  readonly id: string;
  /** The file's whole path. */
  readonly path: string;
  readonly active: boolean;
}

export const Editor = ({ id, path, active }: EditorProps): ReactElement => {
  const place = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** The text as it is on the disk, as last read or saved. */
  const saved = useRef<Text | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const beat = usePulse();
  const root = useContext(ProjectRoot);
  const state = useProject(status, (current) => current);
  // The file's path from the top of the repository; null for a file in none.
  const inside = state?.repository && path.startsWith(`${state.top}/`) ? path.slice(state.top.length + 1) : null;
  const untracked = inside !== null && (state?.files.some((file) => file.path === inside && isUntracked(file)) ?? false);
  const head = `${state?.oid ?? ''}:${state?.branch ?? ''}`;
  const [blameOn, setBlameOn] = useState<boolean>(() => kept('desk:editor:blame', true));
  const [marksOn, setMarksOn] = useState<boolean>(() => kept('desk:editor:marks', true));
  const [based, setBased] = useState<Based | null>(null);
  // Counts the times the text became the file as saved (read, saved, read again), which is when git is asked about it.
  const [version, setVersion] = useState(0);
  const slots = useMemo(() => ({ blame: new Compartment(), marks: new Compartment() }), []);

  useEffect(() => {
    let stale = false;
    const language = new Compartment();
    const save = (editor: EditorView): boolean => {
      const text = editor.state.doc;
      void call('files.write', { path, text: text.toString() })
        .then(() => {
          saved.current = text;
          markDirty(root, id, !editor.state.doc.eq(text));
          setMoved(false);
          setVersion((count) => count + 1);
          pulse();
        })
        .catch(fail);
      return true;
    };
    const start = async (): Promise<void> => {
      const contents = await call<Contents>('files.read', { path });
      if (stale || place.current === null) return;
      if (contents.binary) return setProblem('テキストではないファイルなので、ここでは開けません。');
      if (contents.large) return setProblem(`大きすぎるファイルなので、ここでは開けません（${(contents.size / 1024 / 1024).toFixed(1)} MB）。`);
      const state = EditorState.create({
        doc: contents.text,
        extensions: [
          slots.blame.of([]),
          basicSetup,
          slots.marks.of([]),
          keymap.of([indentWithTab, { key: 'Mod-s', run: save }]),
          language.of([]),
          look,
          colors,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && saved.current) markDirty(root, id, !update.state.doc.eq(saved.current));
          }),
        ],
      });
      const editor = new EditorView({ state, parent: place.current });
      saved.current = state.doc;
      view.current = editor;
      setVersion((count) => count + 1);
      const first = takePlace(root, id);
      if (first) reveal(editor, first);
      const described = LanguageDescription.matchFilename(languages, basename(path));
      const support = await described?.load().catch(() => null);
      if (!stale && support) editor.dispatch({ effects: language.reconfigure(support) });
    };
    start().catch((error: unknown) => {
      if (!stale) setProblem(reason(error));
    });
    return () => {
      stale = true;
      view.current?.destroy();
      view.current = null;
      markDirty(root, id, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, path]);

  // Brought to the front, or asked to show a place while in front: go there, and take the keys.
  const asked = useProject(tabs, (state) => state.places[id]);
  useEffect(() => {
    if (!active || view.current === null) return;
    const place = takePlace(root, id);
    if (place) reveal(view.current, place);
    else view.current.focus();
  }, [active, asked, id]);

  // The file may have changed on the disk: read it again while it is in front.
  useEffect(() => {
    if (!active || view.current === null || saved.current === null) return;
    let stale = false;
    void call<Contents>('files.read', { path })
      .then((contents) => {
        const editor = view.current;
        if (stale || editor === null || saved.current === null || contents.binary || contents.large) return;
        if (contents.text === saved.current.toString()) return;
        if (!editor.state.doc.eq(saved.current)) return setMoved(true);
        const selection = editor.state.selection.main;
        editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: contents.text }, selection: { anchor: Math.min(selection.anchor, contents.text.length), head: Math.min(selection.head, contents.text.length) } });
        saved.current = editor.state.doc;
        markDirty(root, id, false);
        setVersion((count) => count + 1);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [active, beat, id, path]);

  const reload = async (): Promise<void> => {
    const editor = view.current;
    if (editor === null) return;
    const contents = await call<Contents>('files.read', { path });
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: contents.text } });
    saved.current = editor.state.doc;
    markDirty(root, id, false);
    setMoved(false);
    setVersion((count) => count + 1);
  };

  // The two columns beside the text are there only while they are wanted, and only for a file git can know.
  useEffect(() => {
    if (version === 0) return;
    view.current?.dispatch({ effects: [slots.blame.reconfigure(blameOn && inside !== null ? blameGutter : []), slots.marks.reconfigure(marksOn && inside !== null ? marksGutter : [])] });
  }, [blameOn, marksOn, inside !== null, version === 0, slots]);

  // What the branch is compared with: the one chosen in the branch comparison, or the repository's main branch.
  useEffect(() => {
    if (!active || root === null || inside === null || !marksOn) return;
    let stale = false;
    call<Based>('git.base', { root, with: kept<string | null>(`desk:compare:${root}`, null) })
      .then((read) => {
        if (!stale) setBased((current) => (JSON.stringify(current) === JSON.stringify(read) ? current : read));
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [active, root, inside !== null, marksOn, head]);

  /** Puts markers beside the text if it is still the file as saved, which is what they were read for. */
  const put = (effect: StateEffectType<Markers>, make: (doc: Text) => Markers): void => {
    const editor = view.current;
    if (editor === null || saved.current === null || !editor.state.doc.eq(saved.current)) return;
    editor.dispatch({ effects: effect.of(make(editor.state.doc)) });
  };
  const fork = based?.fork ?? null;
  // The lines the branch changed since it left the other, the changes not yet committed among them.
  useEffect(() => {
    if (!active || version === 0 || root === null || inside === null) return;
    if (!marksOn || fork === null) return view.current?.dispatch({ effects: setMarks.of(RangeSet.empty) });
    let stale = false;
    call<Patch>('git.range_diff', { root, from: fork, to: null, path: inside, orig: null, untracked })
      .then((read) => {
        if (!stale) put(setMarks, (doc) => markersAt(doc, lineMarks(parseDiff(read.patch)).map((mark) => [mark.line, new Changed(mark.kind, mark.was)])));
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, version, root, inside, marksOn, fork, untracked, head]);
  // Which commit each line comes from.
  useEffect(() => {
    if (!active || version === 0 || root === null || inside === null) return;
    if (!blameOn || untracked) return view.current?.dispatch({ effects: setBlame.of(RangeSet.empty) });
    let stale = false;
    call<Blamed>('git.blame', { root, path: inside })
      .then((read) => {
        if (!stale) put(setBlame, (doc) => blameMarkers(doc, read));
      })
      .catch(() => view.current?.dispatch({ effects: setBlame.of(RangeSet.empty) }));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, version, root, inside, blameOn, untracked, head]);

  if (problem !== null) return <Empty>{problem}</Empty>;
  return (
    <div className="editor">
      {inside !== null ? (
        <div className="editor-bar">
          <span className="file-head-path" title={path}><bdi>{inside}</bdi></span>
          <Button look="quiet" size="small" className="chip" pressed={marksOn} hint={`${based?.branch ?? '比べる相手のブランチ'} から分かれたあとに変わった行に、印を付けます。印にポインタを置くと、前の内容が出ます。比べる相手は「ブランチ差分」で選びます`} onClick={() => { keep('desk:editor:marks', !marksOn); setMarksOn(!marksOn); }}>
            <GitCompareIcon size={13} />
            <span>{based?.branch ? `${based.branch} との差分` : 'ブランチ差分'}</span>
          </Button>
          <Button look="quiet" size="small" className="chip" pressed={blameOn} hint="行ごとに、その行を最後に変えたコミットの作者と時期を出します" onClick={() => { keep('desk:editor:blame', !blameOn); setBlameOn(!blameOn); }}>
            <UserIcon size={13} />
            <span>行の作者</span>
          </Button>
          <IconButton label="このファイルの履歴" onClick={() => showFileHistory(inside)}><HistoryIcon size={14} /></IconButton>
        </div>
      ) : null}
      {moved ? (
        <div className="banner">
          <span>このファイルはディスク上で変更されています。保存していない変更があります。</span>
          <Button size="small" onClick={() => void reload().catch(fail)}>ディスクの内容を読み込む</Button>
          <Button size="small" onClick={() => setMoved(false)}>このまま編集する</Button>
        </div>
      ) : null}
      {/* The chat takes ⌘S for itself wherever it is pressed; the mark tells it the key is the editor's here. */}
      <div ref={place} className="editor-place" data-own-keys />
    </div>
  );
};

/** Opens the search of the editor that has the keys, for a menu or a button to call. */
export const searchInFile = (element: HTMLElement | null): void => {
  const editor = element ? EditorView.findFromDOM(element) : null;
  if (editor) openSearchPanel(editor);
};
