/**
 * What a conversation's composer and the box a conversation starts from share: t3code's
 * ChatComposer with everything OrangeAgent fixes in it, and OrangeAgent's own controls beside it
 * (the model a message is answered by, its effort, how much its answer carries on, attaching a Drive file). Both are the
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

/** A control under the composer: the choice itself, with no caption beside it, and a step up and down at its right edge. */
const CHOICE_GROUP = 'flex h-11 min-w-0 items-center gap-0.5 rounded-xl border border-border bg-card ps-1 pe-1 text-foreground shadow-xs sm:h-10';
const CHOICE_TRIGGER = 'flex h-9 min-w-0 items-center gap-2.5 rounded-lg ps-2.5 pe-2 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent sm:h-8';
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
 * above or below in the list; the name opens a menu of every model the AI Connection names, in its
 * order, with a way to the screen that adds more. No model is marked as the default: the one
 * shown is the one that answers.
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
              aria-label={`モデル: ${chatWords().modelLabel(model)}`}
              title={`モデル: ${chatWords().modelLabel(model)}`}
              className={CHOICE_TRIGGER}
            />
          }
        >
          <span className={`${CHOICE_VALUE} max-w-40`}>{chatWords().shortModelLabel(model)}</span>
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-64" {...floating}>
          <MenuGroup>
            <MenuGroupLabel>モデル</MenuGroupLabel>
            <MenuRadioGroup value={model} onValueChange={(next: string) => onChange(next)}>
              {models.map((entry) => (
                <MenuRadioItem key={entry} value={entry} className="min-h-11 sm:min-h-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{chatWords().modelLabel(entry)}</span>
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
 * How full the gauge of effort is: the level's place among the levels the model takes, filled
 * from the bottom like a meter, the top level full. Its colour turns at the top level, which
 * costs the most.
 */
function EffortGauge({ levels, at, tall }: {
  readonly levels: number;
  readonly at: number;
  readonly tall: boolean;
}): ReactElement {
  const share = levels === 0 || at < 0 ? 0 : (at + 1) / levels;
  const top = levels > 0 && at === levels - 1;
  return (
    <span
      aria-hidden
      data-chat-effort-gauge={Math.round(share * 100)}
      className={`relative w-1.5 shrink-0 overflow-hidden rounded-full bg-muted-foreground/25 ${tall ? 'h-6 sm:h-5.5' : 'h-4'}`}
    >
      <span
        className={`absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-150 ${top ? 'bg-warning' : 'bg-primary'}`}
        style={{ height: `${share * 100}%` }}
      />
    </span>
  );
}

/**
 * The model's effort, chosen beside the model: OrangeAgent's control. It shows the level in words
 * and as a gauge filled from the bottom up to it. The arrows at its right raise and lower it one
 * level; the words open a menu of the levels the model takes, the highest at the top. Shown only
 * for a model that takes two or more. A model whose level is not known until one is chosen shows
 * an empty gauge, and the first step up from there is the lowest level.
 */
function EffortChoice({ efforts, effort, onChange }: {
  readonly efforts: ReadonlyArray<ChatEffort>;
  readonly effort: ChatEffort | null;
  readonly onChange: (effort: ChatEffort) => void;
}): ReactElement {
  const floating = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState();
  const at = effort === null ? -1 : efforts.indexOf(effort);
  const label = effort === null ? '—' : chatWords().effortLabel(effort);
  const named = effort === null ? '未選択' : label;
  const top = at === efforts.length - 1;
  const step = (by: number): void => {
    const next = efforts[at + by];
    if (next !== undefined) onChange(next);
  };
  return (
    <div role="group" aria-label="Effort" data-chat-choice="effort" className={CHOICE_GROUP}>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <button
              type="button"
              data-chat-effort-choice="true"
              aria-label={`Effort: ${named}`}
              title={`Effort: ${named}`}
              className={CHOICE_TRIGGER}
            />
          }
        >
          <span className={`${CHOICE_VALUE} min-w-7 max-w-24`}>{label}</span>
          <EffortGauge levels={efforts.length} at={at} tall />
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-48" {...floating}>
          <MenuGroup>
            <MenuGroupLabel>Effort</MenuGroupLabel>
            <MenuRadioGroup value={effort ?? ''} onValueChange={(next: ChatEffort) => onChange(next)}>
              {efforts.map((entry, index) => ({ entry, index })).toReversed().map(({ entry, index }) => (
                <MenuRadioItem key={entry} value={entry} className="min-h-11 sm:min-h-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    <EffortGauge levels={efforts.length} at={index} tall={false} />
                    <span className="truncate">{chatWords().effortLabel(entry)}</span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
      <div className="flex shrink-0 flex-col">
        <Step up label="Effort を上げる" disabled={top} onStep={() => step(1)} />
        <Step up={false} label="Effort を下げる" disabled={at <= 0} onStep={() => step(-1)} />
      </div>
    </div>
  );
}

/**
 * The inchworm (尺取虫) that says how much an answer carries on: stretched flat at the fullest
 * level, where nothing is left behind, and drawn up into a higher, narrower arch at each level
 * that leaves more behind. `at` is the level's place among `levels`, the fullest first.
 */
function CarryGlyph({ levels, at }: {
  readonly levels: number;
  readonly at: number;
}): ReactElement {
  const drawn = levels > 1 && at > 0 ? at / (levels - 1) : 0;
  // Its ends come together as its back rises: 9 apart on each side when flat, 4 at the tightest.
  const reach = 9 - 5 * drawn;
  const rise = 14 * drawn;
  // The ground it stands on, lower as the back rises, so that it sits in the middle of its control.
  const ground = 8 + 0.375 * rise;
  const tail = 11.5 - reach;
  const head = 11.5 + reach;
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 16"
      data-chat-carry-glyph={Math.round(drawn * 100)}
      className="shrink-0"
      // Sized here, not by a class: a menu row sizes every icon in it square.
      style={{ width: '1.5rem', height: '1rem' }}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <path d={`M${tail} ${ground} C${tail} ${ground - rise} ${head} ${ground - rise} ${head} ${ground}`} />
      <circle cx={head} cy={ground - 0.4} r="2.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * How much an answer carries on (尺取), chosen beside the effort in the same shape: OrangeAgent's
 * control. It shows the level by the inchworm alone, whose back rises as less is carried on. The
 * arrows at its right raise and lower that back one level; the inchworm opens a menu of the levels
 * by name, each with what it keeps, the highest back at the top. Shown only where the agent
 * carries answers.
 */
function CarryChoice({ carries, carry, onChange }: {
  readonly carries: ReadonlyArray<ChatCarry>;
  readonly carry: ChatCarry;
  readonly onChange: (carry: ChatCarry) => void;
}): ReactElement {
  const floating = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState();
  const said = (level: ChatCarry): { readonly label: string; readonly description: string } => chatWords().carryLabel?.(level) ?? { label: level, description: '' };
  const at = carries.indexOf(carry);
  const named = `圧縮: ${said(carry).label}`;
  const step = (by: number): void => {
    const next = carries[at + by];
    if (next !== undefined) onChange(next);
  };
  return (
    <div role="group" aria-label="圧縮" data-chat-choice="carry" className={CHOICE_GROUP}>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger render={<button type="button" data-chat-carry-choice="true" aria-label={named} title={named} className={CHOICE_TRIGGER} />}>
          <CarryGlyph levels={carries.length} at={at} />
        </MenuTrigger>
        <MenuPopup align="end" className="min-w-64" {...floating}>
          <MenuGroup>
            <MenuGroupLabel>圧縮（次の答えに何を残すか）</MenuGroupLabel>
            <MenuRadioGroup value={carry} onValueChange={(next: ChatCarry) => onChange(next)}>
              {carries.map((entry, index) => ({ entry, index })).toReversed().map(({ entry, index }) => (
                <MenuRadioItem key={entry} value={entry} className="min-h-11 sm:min-h-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><MenuRadioItemIndicator /></span>
                    <CarryGlyph levels={carries.length} at={index} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{said(entry).label}</span>
                      {said(entry).description ? <span className="text-muted-foreground text-xs">{said(entry).description}</span> : null}
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
      <div className="flex shrink-0 flex-col">
        <Step up label="圧縮を強める" disabled={at >= carries.length - 1} onStep={() => step(1)} />
        <Step up={false} label="圧縮を弱める" disabled={at <= 0} onStep={() => step(-1)} />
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
type ChoiceSource = Pick<ChatTransport, 'capabilities' | 'chosenModel' | 'chooseModel' | 'chosenEffort' | 'chooseEffort' | 'chosenCarry' | 'chooseCarry' | 'pickDriveFiles'>;

/**
 * The model and the level of effort a message is sent with, each left out when it is the default,
 * the level its answer is carried at, always named where the agent carries answers, so what the
 * inchworm shows is what is done, and the composer's controls that choose them.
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
      <div data-chat-choices="true" className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center justify-end gap-1.5 px-2 sm:gap-2 pt-2 pb-2 sm:px-0">
        <ModelChoice models={models} model={model} onChange={chooseModel} onManage={onManageModels} />
        {efforts.length > 1 ? <EffortChoice efforts={efforts} effort={effort} onChange={chooseEffort} /> : null}
        {carry === null ? null : <CarryChoice carries={carries} carry={carry} onChange={chooseCarry} />}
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
