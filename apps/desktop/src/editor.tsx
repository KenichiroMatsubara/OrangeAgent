/**
 * The editor: one file's text in CodeMirror. It saves with ⌘S, searches the file with ⌘F, and
 * follows the disk: a file changed underneath (by the agent, by git) is read again by itself
 * unless it holds changes not yet saved, in which case the person is asked which to keep.
 */
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { openSearchPanel } from '@codemirror/search';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { call, reason } from './host';
import { fail } from './notice';
import { pulse, usePulse } from './pulse';
import { useStore } from './store';
import { markDirty, tabs, takePlace, type Place } from './tabs';
import { basename } from './workspace';
import { Empty } from './ui';

interface Contents {
  readonly text: string;
  readonly binary: boolean;
  readonly large: boolean;
  readonly size: number;
}

/** The editor's look, in the app's own colours. */
const look: Extension = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--panel)', color: 'var(--text)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--accent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--selection)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--faint)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--hover) 55%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--raised)', border: 'none', color: 'var(--muted)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--change) 35%, transparent)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--accent) 60%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--info) 22%, transparent)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--info) 30%, transparent)', outline: 'none' },
  '.cm-panels': { backgroundColor: 'var(--raised)', color: 'var(--text)', borderColor: 'var(--border)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-search': { fontFamily: 'var(--sans)', fontSize: '12px', padding: '6px 8px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' },
  '.cm-textfield': { backgroundColor: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '5px', color: 'var(--text)', padding: '2px 6px', fontSize: '12px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--panel)', border: '1px solid var(--border)', borderRadius: '5px', color: 'var(--text)', fontSize: '12px' },
  '.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '3px', color: 'var(--muted)' },
  '.cm-tooltip': { backgroundColor: 'var(--raised)', border: '1px solid var(--border)', borderRadius: '6px', color: 'var(--text)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-text)' },
});

const colors: Extension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.comment, tags.meta], color: 'var(--faint)', fontStyle: 'italic' },
    { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--syn-keyword)' },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--syn-string)' },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--syn-number)' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syn-function)' },
    { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syn-type)' },
    { tag: [tags.propertyName, tags.attributeName], color: 'var(--syn-property)' },
    { tag: [tags.tagName], color: 'var(--syn-tag)' },
    { tag: [tags.heading], fontWeight: '700', color: 'var(--text)' },
    { tag: [tags.link, tags.url], color: 'var(--info)', textDecoration: 'underline' },
    { tag: [tags.emphasis], fontStyle: 'italic' },
    { tag: [tags.strong], fontWeight: '700' },
    { tag: [tags.invalid], color: 'var(--remove)' },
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

  useEffect(() => {
    let stale = false;
    const language = new Compartment();
    const save = (editor: EditorView): boolean => {
      const text = editor.state.doc;
      void call('files.write', { path, text: text.toString() })
        .then(() => {
          saved.current = text;
          markDirty(id, !editor.state.doc.eq(text));
          setMoved(false);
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
          basicSetup,
          keymap.of([indentWithTab, { key: 'Mod-s', run: save }]),
          language.of([]),
          look,
          colors,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && saved.current) markDirty(id, !update.state.doc.eq(saved.current));
          }),
        ],
      });
      const editor = new EditorView({ state, parent: place.current });
      saved.current = state.doc;
      view.current = editor;
      const first = takePlace(id);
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
      markDirty(id, false);
    };
  }, [id, path]);

  // Brought to the front, or asked to show a place while in front: go there, and take the keys.
  const asked = useStore(tabs, (state) => state.places[id]);
  useEffect(() => {
    if (!active || view.current === null) return;
    const place = takePlace(id);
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
        markDirty(id, false);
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
    markDirty(id, false);
    setMoved(false);
  };

  if (problem !== null) return <Empty>{problem}</Empty>;
  return (
    <div className="editor">
      {moved ? (
        <div className="banner">
          <span>このファイルはディスク上で変更されています。保存していない変更があります。</span>
          <button type="button" className="button" data-size="small" onClick={() => void reload().catch(fail)}>ディスクの内容を読み込む</button>
          <button type="button" className="button" data-size="small" onClick={() => setMoved(false)}>このまま編集する</button>
        </div>
      ) : null}
      <div ref={place} className="editor-place" />
    </div>
  );
};

/** Opens the search of the editor that has the keys, for a menu or a button to call. */
export const searchInFile = (element: HTMLElement | null): void => {
  const editor = element ? EditorView.findFromDOM(element) : null;
  if (editor) openSearchPanel(editor);
};
