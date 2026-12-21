/**
 * What a conversation's composer and the box a conversation starts from share: t3code's
 * ChatComposer with everything OrangeAgent fixes in it, and OrangeAgent's own controls beside it
 * (the model a message is answered by, its effort, how much its answer carries on, attaching a Drive file). Both are the
 * same composer, so they type, send, attach, and treat the Enter key alike.
 */
import { replaceComposerContextReferences } from '@t3tools/shared/composerContextReferences.ts';
import { EnvironmentId, type ModelSelection } from '@t3tools/contracts';
import { DEFAULT_RESOLVED_KEYBINDINGS } from '@t3tools/shared/keybindings.ts';
import { HardDriveIcon, PaperclipIcon, SlidersHorizontalIcon } from 'lucide-react';
import { type DragEvent, type ReactElement, type ReactNode, type RefObject, useEffect, useState } from 'react';

import type { ChatComposerHandle, ChatComposerProps } from '~/components/chat/ChatComposer';
import { makeWorkspaceFileDropHandlers } from '~/components/chat/workspaceFileDrop';
import { useComposerMenuProps } from '~/components/chat/composerEventScope';
import { useComposerMenuState } from '~/components/chat/useComposerMenuState';
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuSeparator, MenuTrigger } from '~/components/ui/menu';
import { toastManager } from '~/components/ui/toast';
import type { ShortcutMatchContext } from '~/keybindings';

import type { ChatCapabilities, ChatCarry, ChatEffort, ChatTransport } from './api.ts';
import { ORANGEAGENT_SETTINGS } from './provider.ts';
import { chatWords } from './words.ts';

/** Every conversation is OrangeAgent's own; t3code's environment is a single local one. */
export const ENVIRONMENT_ID = EnvironmentId.make('orangeagent');
export const NO_MODEL: ModelSelection | null = null;
export const noop = (): void => {};
/** Until the server says, the chat offers no choice of model and nothing of Drive. */
const NO_CAPABILITIES: ChatCapabilities = { models: [], efforts: {}, drivePicker: false };
const NO_EFFORTS: ReadonlyArray<ChatEffort> = [];
const NO_CARRIES: ReadonlyArray<ChatCarry> = [];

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

/** The control under the composer: the model that answers, its effort, and how much its answers carry on, in the fewest words. */
const CHOICE_TRIGGER = 'flex h-11 min-w-0 items-center gap-2 rounded-full border border-border bg-card ps-4 pe-3.5 text-start text-foreground shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent sm:h-9';
const CHOICE_VALUE = 'min-w-0 truncate font-medium text-sm';
const CHOICE_ROW = 'min-h-11 sm:min-h-9';

/**
 * The inchworm (尺取虫) that says how much an answer carries on: stretched flat at the fullest
 * level, where nothing is left behind, and drawn up into a higher, narrower arch at each level
 * that leaves more behind. `at` is the level's place among `levels`, the fullest first.
 */
export function CarryGlyph({ levels, at, className }: {
  readonly levels: number;
  readonly at: number;
  readonly className?: string;
}): ReactElement {
  const drawn = levels > 1 && at > 0 ? at / (levels - 1) : 0;
  // Its ends come together as its back rises: 9 apart on each side when flat, 4 at the tightest.
  const reach = 9 - 5 * drawn;
  const rise = 14 * drawn;
  const tail = 11.5 - reach;
  const head = 11.5 + reach;
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 16"
      data-chat-carry-glyph={Math.round(drawn * 100)}
      className={`shrink-0 ${className ?? ''}`}
      // Sized here, not by a class: a menu row sizes every icon in it square.
      style={{ width: '1.5rem', height: '1rem' }}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <path d={`M${tail} 13 C${tail} ${13 - rise} ${head} ${13 - rise} ${head} 13`} />
      <circle cx={head} cy="12.6" r="2.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * The model a message is answered by, its effort, and how much its answer carries on (尺取),
 * chosen under the composer: OrangeAgent's control. It is one pill that says each in the fewest
 * words, the model by its short name (Opus 5.5), the effort by its level alone (高), and the carry
 * by an inchworm drawn up as far as its level leaves behind, with no caption for any: what each
 * is, the menu the pill opens says. That menu lists every model the AI Connection names, in its
 * order, the levels of effort the model takes, the lowest at the left, the levels an answer is
 * carried at, the fullest first, and a way to the screen that adds more models. Choosing leaves
 * the menu open, so all three are set in one visit. No choice is marked as the default: what is
 * shown is what answers. Effort is offered only for a model that takes two or more levels, and
 * carry only where the agent carries answers.
 */
function AnswerChoice({ models, model, onModel, onManage, efforts, effort, onEffort, carries, carry, onCarry }: {
  readonly models: ReadonlyArray<string>;
  readonly model: string;
  readonly onModel: (model: string) => void;
  readonly onManage: (() => void) | undefined;
  readonly efforts: ReadonlyArray<ChatEffort>;
  readonly effort: ChatEffort | null;
  readonly onEffort: (effort: ChatEffort) => void;
  readonly carries: ReadonlyArray<ChatCarry>;
  readonly carry: ChatCarry | null;
  readonly onCarry: (carry: ChatCarry) => void;
}): ReactElement {
  const floating = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState();
  const words = chatWords();
  const leveled = efforts.length > 1;
  const carried = (level: ChatCarry): { readonly label: string; readonly description: string } => words.carryLabel?.(level) ?? { label: level, description: '' };
  const effortName = effort === null ? '—' : words.effortLabel(effort);
  const named = [
    `モデル: ${words.modelLabel(model)}`,
    ...(leveled ? [`Effort: ${effort === null ? '未選択' : effortName}`] : []),
    ...(carry === null ? [] : [`圧縮: ${carried(carry).label}`]),
  ].join('、');
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger render={<button type="button" data-chat-answer-choice="true" aria-label={named} title={named} className={CHOICE_TRIGGER} />}>
        <span data-chat-choice="model" className={`${CHOICE_VALUE} max-w-40`}>{words.shortModelLabel(model)}</span>
        {leveled ? <span data-chat-choice="effort" className="shrink-0 text-muted-foreground text-sm">{effortName}</span> : null}
        {carry === null ? null : <CarryGlyph levels={carries.length} at={carries.indexOf(carry)} className="text-muted-foreground" />}
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-72" {...floating}>
        <MenuGroup data-chat-choice-group="model">
          <MenuGroupLabel>モデル</MenuGroupLabel>
          <MenuRadioGroup value={model} onValueChange={(next: string) => onModel(next)}>
            {models.map((entry) => (
              <MenuRadioItem key={entry} value={entry} className={CHOICE_ROW}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{words.modelLabel(entry)}</span>
                    {words.modelLabel(entry) === entry ? null : <span className="truncate text-muted-foreground text-xs">{entry}</span>}
                  </span>
                  <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {leveled ? (
          <>
            <MenuSeparator />
            <MenuGroup data-chat-choice-group="effort">
              <MenuGroupLabel>Effort</MenuGroupLabel>
              <MenuRadioGroup value={effort ?? ''} onValueChange={(next: ChatEffort) => onEffort(next)} className="flex gap-1 px-1 pb-1">
                {efforts.map((entry) => (
                  <MenuRadioItem key={entry} value={entry} className={`${CHOICE_ROW} flex-1 justify-center rounded-md border border-border px-1 text-center data-checked:border-foreground/40`}>
                    {words.effortLabel(entry)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </>
        ) : null}
        {carry === null ? null : (
          <>
            <MenuSeparator />
            <MenuGroup data-chat-choice-group="carry">
              <MenuGroupLabel>圧縮（次の答えに何を残すか）</MenuGroupLabel>
              <MenuRadioGroup value={carry} onValueChange={(next: ChatCarry) => onCarry(next)}>
                {carries.map((entry, index) => (
                  <MenuRadioItem key={entry} value={entry} className={CHOICE_ROW}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <CarryGlyph levels={carries.length} at={index} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{carried(entry).label}</span>
                        {carried(entry).description ? <span className="text-muted-foreground text-xs">{carried(entry).description}</span> : null}
                      </span>
                      <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </>
        )}
        {onManage === undefined ? null : (
          <>
            <MenuSeparator />
            <MenuItem className={CHOICE_ROW} onClick={onManage}>
              <SlidersHorizontalIcon />
              {models.length > 1 ? 'モデルを追加・並べ替え' : 'ほかのモデルを追加'}
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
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
type ChoiceSource = Pick<ChatTransport, 'capabilities' | 'chosenModel' | 'chooseModel' | 'chosenEffort' | 'chooseEffort' | 'chosenCarry' | 'chooseCarry' | 'pickDriveFiles'>;

/**
 * The model and the level of effort a message is sent with, each left out when it is the default,
 * the level its answer is carried at, always named where the agent carries answers, so what the
 * inchworm shows is what is done, and the composer's control that chooses them.
 */
export interface ModelChoices {
  readonly choice: { readonly model?: string; readonly effort?: ChatEffort; readonly carry?: ChatCarry };
  /** Whether Google Picker is configured, so a file can be saved in a Drive folder the person chooses. */
  readonly drivePicker: boolean;
  /** The model, its effort and the carry, as a row of their own under the composer; null when the server offers no model. */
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
  const [pickedCarry, setPickedCarry] = useState<ChatCarry | null>(() => source.chosenCarry?.() ?? null);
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
  const carries = capabilities.carries?.levels ?? NO_CARRIES;
  // A level this browser chose that the agent no longer offers falls back to the agent's own.
  const carry = capabilities.carries ? (pickedCarry !== null && carries.includes(pickedCarry) ? pickedCarry : capabilities.carries.default) : null;
  const chooseCarry = (next: ChatCarry): void => {
    setPickedCarry(next);
    source.chooseCarry?.(next);
  };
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
    choice: { ...(chosenModel ? { model: chosenModel } : {}), ...(chosenEffort ? { effort: chosenEffort } : {}), ...(carry !== null ? { carry } : {}) },
    choiceRow: models.length > 0 ? (
      <div data-chat-choices="true" className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center justify-end gap-2 px-2 pt-2 pb-2 sm:px-0">
        <AnswerChoice
          models={models} model={model} onModel={chooseModel} onManage={onManageModels}
          efforts={efforts} effort={effort} onEffort={chooseEffort}
          carries={carries} carry={carry} onCarry={chooseCarry}
        />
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
