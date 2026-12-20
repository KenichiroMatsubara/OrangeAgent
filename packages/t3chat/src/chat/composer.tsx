/**
 * What a conversation's composer and the box a conversation starts from share: t3code's
 * ChatComposer with everything OrangeAgent fixes in it, and OrangeAgent's own controls beside it
 * (the model a message is answered by, how hard it thinks, attaching a Drive file). Both are the
 * same composer, so they type, send, attach, and treat the Enter key alike.
 */
import { replaceComposerContextReferences } from '@t3tools/shared/composerContextReferences.ts';
import { EnvironmentId, type ModelSelection } from '@t3tools/contracts';
import { DEFAULT_RESOLVED_KEYBINDINGS } from '@t3tools/shared/keybindings.ts';
import { ChevronDownIcon, ChevronUpIcon, HardDriveIcon, PaperclipIcon, SlidersHorizontalIcon } from 'lucide-react';
import { type DragEvent, type ReactElement, type ReactNode, type RefObject, useEffect, useState } from 'react';

import type { ChatComposerHandle, ChatComposerProps } from '~/components/chat/ChatComposer';
import { makeWorkspaceFileDropHandlers } from '~/components/chat/workspaceFileDrop';
import { useComposerMenuProps } from '~/components/chat/composerEventScope';
import { useComposerMenuState } from '~/components/chat/useComposerMenuState';
import { EffortGlyph } from '~/components/chat/EffortGlyph';
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuSeparator, MenuTrigger } from '~/components/ui/menu';
import { toastManager } from '~/components/ui/toast';
import type { ShortcutMatchContext } from '~/keybindings';

import type { ChatCapabilities, ChatEffort, ChatTransport } from './api.ts';
import { ORANGEAGENT_SETTINGS } from './provider.ts';
import { chatWords } from './words.ts';

/** Every conversation is OrangeAgent's own; t3code's environment is a single local one. */
export const ENVIRONMENT_ID = EnvironmentId.make('orangeagent');
export const NO_MODEL: ModelSelection | null = null;
export const noop = (): void => {};
/** Until the server says, the chat offers no choice of model and nothing of Drive. */
const NO_CAPABILITIES: ChatCapabilities = { models: [], efforts: {}, drivePicker: false };
const NO_EFFORTS: ReadonlyArray<ChatEffort> = [];

/** Says what the transport refused, in its own words; what happened otherwise arrives as the conversation's events. */
export const failed = (title: string, error: unknown): void => {
  toastManager.add({ type: 'error', title, description: error instanceof Error ? error.message : String(error) });
};

/** What a person wrote, with each picture or file named in it by its name; the files travel beside it. */
export const writtenText = (prompt: string): string => replaceComposerContextReferences(prompt, (reference) => reference.label).trim();

const shortcutContext = (): ShortcutMatchContext => ({
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
});

/**
 * Everything of t3code's composer OrangeAgent fixes, the same wherever it is shown: no workspace,
 * terminal, pull request, provider picker or upload service, pictures and files sent with their
 * message, one OrangeAgent provider in a single local environment.
 */
export const COMPOSER_FIXED = {
  environmentId: ENVIRONMENT_ID,
  canOperateThread: true,
  // OrangeAgent keeps no upload service: pictures and files are sent with their message.
  attachmentUploadsCapabilityKnown: false,
  supportsAttachmentUploads: false,
  supportsQuestionAttachments: false,
  maxFileAttachmentBytes: null,
  routeKind: 'server',
  draftId: null,
  supportsMultipleModels: false,
  promptHistoryEntries: [],
  projectSelectionRequired: false,
  canResume: false,
  sendDisabledReason: null,
  isPreparingWorktree: false,
  bannerItems: [],
  resumeCompactionTokens: null,
  keepFullHistory: false,
  onToggleKeepFullHistory: noop,
  environmentUnavailable: null,
  onHeldRequestIdsChange: noop,
  pendingUserInputs: [],
  activePendingIsResponding: false,
  lockedProvider: null,
  providerCatalogKnown: true,
  activeProjectDefaultModelSelection: NO_MODEL,
  compactThreadUnavailable: true,
  compactDisabled: true,
  resolvedTheme: 'light',
  settings: ORANGEAGENT_SETTINGS,
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
  getShortcutContext: shortcutContext,
  terminalOpen: false,
  gitCwd: null,
  pullRequestProjectId: null,
  pullRequestRepository: null,
  threadPullRequests: undefined,
  onPageScrollKeyDown: noop,
  onPageScrollKeyUp: noop,
  onPageScrollRelease: noop,
  onCompactContext: noop,
  onResume: noop,
  onSelectActivePendingUserInputOption: noop,
  onAdvanceActivePendingUserInput: noop,
  onDismissActivePendingUserInput: noop,
  onPreviousActivePendingUserInputQuestion: noop,
  onChangeActivePendingUserInputCustomAnswer: noop,
  onProviderModelSelect: noop,
  onOpenProviderSetup: noop,
  getModelDisabledReason: () => null,
  scheduleComposerFocus: noop,
  setThreadError: noop,
  onFileOpen: noop,
} satisfies Partial<ChatComposerProps>;

/** A control under the composer: what it chooses in small words, the choice itself, and a step up and down at its right edge. */
const CHOICE_GROUP = 'flex h-11 min-w-0 items-center gap-0.5 rounded-xl border border-border bg-card ps-1 pe-1 text-foreground shadow-xs sm:h-10';
const CHOICE_TRIGGER = 'flex h-9 min-w-0 items-center gap-2.5 rounded-lg ps-2.5 pe-2 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent sm:h-8';
const CHOICE_CAPTION = 'shrink-0 text-muted-foreground text-xs';
const CHOICE_VALUE = 'min-w-0 truncate font-medium text-sm';

/** One step to the choice beside the one shown; it stops at the ends of the list. */
function Step({ up, label, disabled, onStep }: {
  readonly up: boolean;
  readonly label: string;
  readonly disabled: boolean;
  readonly onStep: () => void;
}): ReactElement {
  const Icon = up ? ChevronUpIcon : ChevronDownIcon;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onStep}
      className="flex h-4.5 w-8 items-center justify-center rounded-md text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 sm:h-4 sm:w-7"
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  );
}

/**
 * The model a message is answered by, chosen under the composer: OrangeAgent's control. It always
 * names the model that will answer in words (Opus 5.5). The arrows at its right step to the model
 * above or below in the list; the name opens a menu of every model the AI Connection names, the
 * default first, with a way to the screen that adds more.
 */
function ModelChoice({ models, model, onChange, onManage }: {
  readonly models: ReadonlyArray<string>;
  readonly model: string;
  readonly onChange: (model: string) => void;
  readonly onManage: (() => void) | undefined;
}): ReactElement {
  const floating = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState();
  const at = models.indexOf(model);
  const step = (by: number): void => {
    const next = models[at + by];
    if (next !== undefined) onChange(next);
  };
  return (
    <div role="group" aria-label="モデル" data-chat-choice="model" className={CHOICE_GROUP}>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <button
              type="button"
              data-chat-model-choice="true"
              aria-label={`答えるモデル: ${chatWords().modelLabel(model)}`}
              title={`答えるモデル: ${chatWords().modelLabel(model)}`}
              className={CHOICE_TRIGGER}
            />
          }
        >
          <span className={CHOICE_CAPTION}>モデル</span>
          <span className={`${CHOICE_VALUE} max-w-40`}>{chatWords().shortModelLabel(model)}</span>
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-64" {...floating}>
          <MenuGroup>
            <MenuGroupLabel>答えるモデル</MenuGroupLabel>
            <MenuRadioGroup value={model} onValueChange={(next: string) => onChange(next)}>
              {models.map((entry, index) => (
                <MenuRadioItem key={entry} value={entry} className="min-h-11 sm:min-h-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">
                        {chatWords().modelLabel(entry)}
                        {index === 0 ? <span className="ms-1.5 text-muted-foreground text-xs">既定</span> : null}
                      </span>
                      {chatWords().modelLabel(entry) === entry ? null : <span className="truncate text-muted-foreground text-xs">{entry}</span>}
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
          {onManage === undefined ? null : (
            <>
              <MenuSeparator />
              <MenuItem className="min-h-11 sm:min-h-9" onClick={onManage}>
                <SlidersHorizontalIcon />
                {models.length > 1 ? 'モデルを追加・並べ替え' : 'ほかのモデルを追加'}
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
      {models.length > 1 ? (
        <div className="flex shrink-0 flex-col">
          <Step up label="上のモデルに切り替える" disabled={at <= 0} onStep={() => step(-1)} />
          <Step up={false} label="下のモデルに切り替える" disabled={at >= models.length - 1} onStep={() => step(1)} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * How hard the model thinks, chosen beside the model: OrangeAgent's control. It always shows the
 * level in words and as marks filled up to it. The arrows at its right raise and lower it one
 * level; the words open a menu of the levels the model takes, the lightest first, the one it
 * thinks at when none is named marked 既定 where that is known. Shown only for a model that takes
 * two or more; until one is chosen for a model whose default is not known, it reads 既定, and the
 * first step up from there is the lightest level.
 */
function EffortChoice({ efforts, fallback, effort, onChange }: {
  readonly efforts: ReadonlyArray<ChatEffort>;
  readonly fallback: ChatEffort | null;
  readonly effort: ChatEffort | null;
  readonly onChange: (effort: ChatEffort) => void;
}): ReactElement {
  const floating = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState();
  const label = effort === null ? '既定' : chatWords().effortLabel(effort);
  const at = effort === null ? -1 : efforts.indexOf(effort);
  const top = at === efforts.length - 1;
  const step = (by: number): void => {
    const next = efforts[at + by];
    if (next !== undefined) onChange(next);
  };
  return (
    <div role="group" aria-label="考える深さ" data-chat-choice="effort" className={CHOICE_GROUP}>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <button
              type="button"
              data-chat-effort-choice="true"
              aria-label={`考える深さ: ${label}`}
              title={`考える深さ: ${label}`}
              className={CHOICE_TRIGGER}
            />
          }
        >
          <span className={CHOICE_CAPTION}>考える深さ</span>
          <span className="flex min-w-12 flex-col items-center gap-1">
            <span className={`${CHOICE_VALUE} max-w-24 leading-none`}>{label}</span>
            <span aria-hidden className="flex gap-0.5">
              {efforts.map((entry, index) => (
                <span key={entry} className={`h-1 w-2 rounded-full ${index > at ? 'bg-muted-foreground/30' : top ? 'bg-warning' : 'bg-primary'}`} />
              ))}
            </span>
          </span>
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-48" {...floating}>
          <MenuGroup>
            <MenuGroupLabel>考える深さ</MenuGroupLabel>
            <MenuRadioGroup value={effort ?? ''} onValueChange={(next: ChatEffort) => onChange(next)}>
              {efforts.map((entry, index) => (
                <MenuRadioItem key={entry} value={entry} className="min-h-11 sm:min-h-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    <EffortGlyph count={efforts.length} filled={index + 1} />
                    <span className="truncate">
                      {chatWords().effortLabel(entry)}
                      {entry === fallback ? <span className="ms-1.5 text-muted-foreground text-xs">既定</span> : null}
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
      <div className="flex shrink-0 flex-col">
        <Step up label="考える深さを上げる" disabled={top} onStep={() => step(1)} />
        <Step up={false} label="考える深さを下げる" disabled={at <= 0} onStep={() => step(-1)} />
      </div>
    </div>
  );
}

/** Attaches files the person picks in Drive, as if chosen from their computer: beside the clip, only where Google Picker is configured. */
function DriveAttachButton({ pick, attach }: {
  readonly pick: () => Promise<ReadonlyArray<File>>;
  readonly attach: (files: File[]) => Promise<boolean>;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      aria-label="Drive から添付"
      title="Drive から添付"
      disabled={busy}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        setBusy(true);
        pick().then(
          (files) => (files.length ? attach([...files]) : false),
          (error: unknown) => failed('Drive のファイルを添付できませんでした', error),
        ).finally(() => setBusy(false));
      }}
      className="inline-flex size-8 items-center justify-center rounded-md text-foreground/80 hover:bg-accent hover:text-foreground disabled:opacity-60 sm:size-7"
    >
      <HardDriveIcon aria-hidden className={busy ? 'size-4 animate-pulse' : 'size-4'} />
    </button>
  );
}

/** Where the composer reads the models offered and remembers the one chosen: a conversation's transport, or the box a conversation starts from. */
type ChoiceSource = Pick<ChatTransport, 'capabilities' | 'chosenModel' | 'chooseModel' | 'chosenEffort' | 'chooseEffort' | 'pickDriveFiles'>;

/** The model and the level of effort a message is sent with, each left out when it is the default, and the composer's controls that choose them. */
export interface ModelChoices {
  readonly choice: { readonly model?: string; readonly effort?: ChatEffort };
  /** Whether Google Picker is configured, so a file can be saved in a Drive folder the person chooses. */
  readonly drivePicker: boolean;
  /** The model and how hard it thinks, as a row of their own under the composer, where each is always named in words; null when the server offers no model. */
  readonly choiceRow: ReactNode;
  readonly extraAttachActions: ChatComposerProps['extraAttachActions'];
}

/**
 * The models the server offers, read once, and the one chosen: a model this browser chose that
 * the server no longer offers falls back to the default, and a level the model does not take to
 * the one it thinks at when none is named. The default of each goes unnamed, so the server
 * answers with whatever its default is when the message arrives.
 */
export const useModelChoices = (source: ChoiceSource, onManageModels: (() => void) | undefined): ModelChoices => {
  const [capabilities, setCapabilities] = useState<ChatCapabilities>(NO_CAPABILITIES);
  const [picked, setPicked] = useState<string | null>(() => source.chosenModel?.() ?? null);
  const [pickedEffort, setPickedEffort] = useState<ChatEffort | null>(() => source.chosenEffort?.() ?? null);
  useEffect(() => {
    let current = true;
    source.capabilities?.().then((read) => {
      if (current) setCapabilities(read);
    }, () => undefined);
    return () => {
      current = false;
    };
  }, [source]);
  const models = capabilities.models;
  const model = picked !== null && models.includes(picked) ? picked : models[0] ?? '';
  const chosenModel = model && model !== models[0] ? model : undefined;
  const efforts = capabilities.efforts[model]?.levels ?? NO_EFFORTS;
  const fallbackEffort = capabilities.efforts[model]?.default ?? null;
  const effort = pickedEffort !== null && efforts.includes(pickedEffort) ? pickedEffort : fallbackEffort;
  const chosenEffort = effort !== null && effort !== fallbackEffort ? effort : undefined;
  const chooseModel = (next: string): void => {
    setPicked(next);
    source.chooseModel?.(next);
  };
  const chooseEffort = (next: ChatEffort): void => {
    setPickedEffort(next);
    source.chooseEffort?.(next);
  };
  const pick = source.pickDriveFiles;
  return {
    drivePicker: capabilities.drivePicker,
    choice: { ...(chosenModel ? { model: chosenModel } : {}), ...(chosenEffort ? { effort: chosenEffort } : {}) },
    choiceRow: models.length > 0 ? (
      <div data-chat-choices="true" className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center justify-end gap-2 px-2 pt-2 pb-2 sm:px-0">
        <ModelChoice models={models} model={model} onChange={chooseModel} onManage={onManageModels} />
        {efforts.length > 1 ? <EffortChoice efforts={efforts} fallback={fallbackEffort} effort={effort} onChange={chooseEffort} /> : null}
      </div>
    ) : null,
    extraAttachActions: capabilities.drivePicker && pick
      ? (attach) => <DriveAttachButton pick={() => pick()} attach={attach} />
      : undefined,
  };
};

/** What an area of the chat takes to receive files dragged onto it, and whether one is being dragged over it now. */
export interface FileDrop {
  readonly over: boolean;
  readonly handlers: {
    readonly onDragEnterCapture: (event: DragEvent<HTMLElement>) => void;
    readonly onDragOverCapture: (event: DragEvent<HTMLElement>) => void;
    readonly onDragLeaveCapture: (event: DragEvent<HTMLElement>) => void;
    readonly onDropCapture: (event: DragEvent<HTMLElement>) => void;
  };
}

/**
 * Files dragged onto the chat (from a folder, the desktop, or a browser's list of downloads) are
 * attached to the message being written, as if picked with the clip. The whole area takes them,
 * not the composer alone, so they need not be aimed. A folder is not a file and is refused in words.
 */
export const useFileDrop = (composerRef: RefObject<ChatComposerHandle | null>): FileDrop => {
  const [over, setOver] = useState(false);
  const drop = makeWorkspaceFileDropHandlers({
    setDragActive: setOver,
    addFiles: (files) => composerRef.current?.addDroppedFiles(files),
    addFolders: () => toastManager.add({ type: 'error', title: 'フォルダは添付できません', description: 'ファイルを選んで置いてください。' }),
  });
  return {
    over,
    handlers: {
      onDragEnterCapture: drop.onDragEnter,
      onDragOverCapture: drop.onDragOver,
      onDragLeaveCapture: drop.onDragLeave,
      onDropCapture: drop.onDrop,
    },
  };
};

/** Shown over the area while a file is dragged over it, so it is plain that letting go attaches it. */
export function DropHint({ over }: { readonly over: boolean }): ReactElement | null {
  if (!over) return null;
  return (
    <div data-chat-drop-hint="true" className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-primary border-dashed bg-background/80">
      <span className="flex items-center gap-2 rounded-xl bg-card px-4 py-3 font-medium text-base text-foreground shadow-sm">
        <PaperclipIcon aria-hidden className="size-5" />
        ここに置くと添付します
      </span>
    </div>
  );
}
