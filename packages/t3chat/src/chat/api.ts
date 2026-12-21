/**
 * The seam between OrangeAgent and the chat copied from t3code. OrangeAgent owns this file and
 * everything under `src/chat`; the rest of `src` is the copy (NOTICE.md).
 *
 * A conversation is a log of events numbered per conversation (ADR 0201). The transport
 * delivers that log as frames, each the JSON text of one t3code
 * `OrchestrationV2ThreadStreamItem`: a `snapshot` of the whole conversation, `synchronized` once
 * the snapshot is current, then one `event` per change with the next `sequence`. A frame the
 * client has already applied is skipped, so a transport may replay freely.
 */

import type { Ref } from 'react';

/**
 * How hard a model thinks before it answers, by the name the server gives the level. The chat
 * offers the levels the server says a model takes and reads each by the product's words
 * (words.ts); it knows no level of its own.
 */
export type ChatEffort = string;

/** The levels one model takes, the lightest first, and the one it thinks at when none is named, when that is known. */
export interface ChatEfforts {
  readonly levels: ReadonlyArray<ChatEffort>;
  readonly default: ChatEffort | null;
}

/**
 * How much of an answer's work the answers after it are told (尺取), by the name the agent gives
 * the level. The chat offers the levels the agent names, the fullest first, and reads each by the
 * product's words (words.ts); it knows no level of its own, nor what any keeps.
 */
export type ChatCarry = string;

/** The levels an agent carries an answer at, the fullest first, and the one a message that names none is carried at. */
export interface ChatCarries {
  readonly levels: ReadonlyArray<ChatCarry>;
  readonly default: ChatCarry;
}

/** How a person answers a write that waits for approval. */
export type ChatDecision = 'accept' | 'acceptForSession' | 'acceptAlways' | 'decline' | 'cancel';

/** A conversation's approval mode: no writes offered, ask before each, let a judge decide (where the server can ask one), or never ask. */
export type ChatMode = 'read_only' | 'ask' | 'edits' | 'auto' | 'unrestricted';

/** How a message sent while an answer is being written reaches it: handed to it at its next step, or queued after it. */
export type ChatDelivery = 'steer' | 'queue';

/** What a person does to a queued message: send it now, remove it, rewrite it, or move it before another (or last). */
export type ChatQueueChange =
  | { readonly action: 'send'; readonly runId: string }
  | { readonly action: 'remove'; readonly runId: string }
  | { readonly action: 'edit'; readonly runId: string; readonly text: string }
  | { readonly action: 'move'; readonly runId: string; readonly beforeRunId: string | null };

/** What a message carries besides its words. */
export interface ChatSendOptions {
  /** Left out, a message sent while an answer is being written is handed to it. */
  readonly delivery?: ChatDelivery;
  /** Files and pictures sent with the message. */
  readonly files?: ReadonlyArray<File>;
  /** One of the models the server offers to answer with; left out, its default. */
  readonly model?: string;
  /** One of the levels of effort the server says the model takes; left out, the model's own. */
  readonly effort?: ChatEffort;
  /** One of the levels the server carries an answer at; left out, the server's own. */
  readonly carry?: ChatCarry;
}

/** What the chat offers a person besides writing, as the server says. */
export interface ChatCapabilities {
  /** The models a message may be answered by, the default first; a choice is offered only among two or more. */
  readonly models: ReadonlyArray<string>;
  /** The levels of effort each model takes, the lightest first, and the one it thinks at when none is named; a model left out offers no choice of effort. */
  readonly efforts: Readonly<Record<string, ChatEfforts>>;
  /** The levels an answer may be carried at; left out, where the server carries every answer its own way, no choice is offered. */
  readonly carries?: ChatCarries;
  /** Whether Google Picker is configured: a Drive file can be attached, and a file saved in a Drive folder the person chooses. */
  readonly drivePicker: boolean;
}

/** A command or Skill the agent takes when a message begins with `/` and its name. */
export interface ChatCommand {
  readonly name: string;
  /** What it does or when to use it, shown beside the name. */
  readonly description?: string;
  /** What to write after the name, when it takes something. */
  readonly hint?: string;
}

/** What the person is likely to write next after the answer `runId`, or null; `runId` is null when no answer has ended. */
export interface ChatSuggestion {
  readonly runId: string | null;
  readonly text: string | null;
}

/** What the chat needs from the server, whatever carries it (a Durable Object, a mock). */
export interface ChatTransport {
  /**
   * Starts delivering one conversation's frames to `onFrame`, beginning after `afterSequence`
   * (0 for a fresh snapshot), and returns the function that stops them.
   */
  subscribe(threadId: string, afterSequence: number, onFrame: (frame: string) => void): () => void;
  /**
   * Answers the approval request `requestId`; `feedback`, given with a decline when the person
   * typed a message instead, is told to the model. Rejects, in words a person reads, when it was
   * not taken.
   */
  respond(requestId: string, decision: ChatDecision, feedback?: string): Promise<void>;
  /**
   * The approval modes the server offers the conversation, read-only first; the composer offers
   * these and no other. Rejects, in words a person reads, when they could not be read.
   */
  modes(): Promise<ReadonlyArray<ChatMode>>;
  /** Sets the conversation's approval mode, from its next tool call; rejects, in words a person reads, when it was not set. */
  setMode(mode: ChatMode): Promise<void>;
  /**
   * Sends what the person wrote, with any files: as the next message, or, while an answer is
   * being written, handed to it or queued after it. Rejects, in words a person reads, when it
   * was not sent.
   */
  send(text: string, options?: ChatSendOptions): Promise<void>;
  /** Changes a queued message; rejects, in words a person reads, when it was not changed. */
  changeQueue(change: ChatQueueChange): Promise<void>;
  /** Stops the answer being written; rejects, in words a person reads, when it could not. */
  interrupt(): Promise<void>;
  /**
   * Rewinds the conversation to an earlier message of the person's, by the id its item's message
   * carries, and asks it again as `text`, with the files it was sent with but those `drop` names
   * and then the `files` added: the answer it began and every answer after it are taken back.
   * Rejects, in words a person reads, when it was not.
   */
  rewind(messageId: string, text: string, options?: { readonly model?: string; readonly effort?: ChatEffort; readonly carry?: ChatCarry; readonly drop?: ReadonlyArray<string>; readonly files?: ReadonlyArray<File> }): Promise<void>;
  /** Continues the conversation from the answer of `runId` as a new conversation, and resolves with its id. */
  fork(runId: string): Promise<string>;
  /**
   * What the person is likely to write next after the conversation's latest answer, greyed in the
   * empty composer until they type, or null text when nothing is suggested; `runId` names the answer
   * it follows. Left out, nothing is suggested.
   */
  suggestion?(): Promise<ChatSuggestion>;
  /**
   * Whether a passage selected in an answer can be quoted into the message being written. The
   * message then carries the quote as a link, and the transport tells the model the quoted words
   * (`toldText` in wire.ts). Left out, nothing is quoted.
   */
  readonly quotes?: boolean;
  /**
   * The commands and Skills the agent takes, offered by name as soon as `/` is typed and narrowed
   * as the name is. Resolves once they are known. Left out, none is offered.
   */
  commands?(): Promise<ReadonlyArray<ChatCommand>>;
  /** What the chat offers besides writing; left out, no model is chosen and nothing reaches Drive. */
  capabilities?(): Promise<ChatCapabilities>;
  /** The model this browser last chose to answer with, or null. */
  chosenModel?(): string | null;
  /** Remembers the model chosen, for the next message and the next screen. */
  chooseModel?(model: string): void;
  /** The level of effort this browser last chose, or null. */
  chosenEffort?(): ChatEffort | null;
  /** Remembers the level of effort chosen, for the next message and the next screen. */
  chooseEffort?(effort: ChatEffort): void;
  /** The level this browser last chose for what an answer carries on, or null. */
  chosenCarry?(): ChatCarry | null;
  /** Remembers the level chosen, for the next message and the next screen. */
  chooseCarry?(carry: ChatCarry): void;
  /**
   * Saves a file of the conversation to Drive, in a folder the person chooses each time; there is no
   * default folder. Resolves with where it was saved, or null when the person chose no folder.
   */
  saveToDrive?(fileId: string): Promise<{ readonly url: string } | null>;
  /** Lets the person choose files in Drive and resolves with them, to attach as files from their computer; none when they chose nothing. */
  pickDriveFiles?(): Promise<ReadonlyArray<File>>;
  /** Where each attachment of a message can be read, by its id, when the transport knows. */
  readonly attachmentUrls?: ReadonlyMap<string, string>;
}

export interface ChatSurfaceProps {
  readonly threadId: string;
  readonly transport: ChatTransport;
  /** Opens another conversation, as one continued from this one. */
  readonly onOpenThread?: (threadId: string) => void;
  /** Says what the conversation is called whenever that changes, as its first message or a rename names it. */
  readonly onTitle?: (title: string) => void;
  /** Opens the screen where the models a message may be answered by are added and ordered. */
  readonly onManageModels?: () => void;
  /** Opens an Artifact an answer wrote, by its name; left out, an Artifact is named under its answer but not opened. */
  readonly onOpenArtifact?: (artifact: { readonly name: string; readonly title: string }) => void;
}

/** What a conversation is started with besides its first message's words. */
export interface ChatStartOptions extends Omit<ChatSendOptions, 'delivery'> {
  /** The approval mode chosen in the box; left out, the conversation starts in the mode the server gives a new one. */
  readonly mode?: ChatMode;
}

/** The approval modes the box a conversation starts from offers, read-only first, and the one a new conversation starts in. */
export interface ChatStartModes {
  readonly modes: ReadonlyArray<ChatMode>;
  readonly mode: ChatMode;
}

/** What the box a conversation starts from needs: what a conversation's composer offers, and a way to start one. */
export type ChatStarterSource = Pick<ChatTransport, 'capabilities' | 'chosenModel' | 'chooseModel' | 'chosenEffort' | 'chooseEffort' | 'chosenCarry' | 'chooseCarry' | 'pickDriveFiles'> & {
  /** The approval modes offered and the one a new conversation starts in; until they are read, or where they cannot be, no mode is offered. */
  readonly modes: () => Promise<ChatStartModes>;
  /**
   * Starts a new conversation with what the person wrote as its first message: true once it has
   * started, when the box empties, and false when it did not, when the box keeps what was written
   * and the screen says why.
   */
  readonly start: (text: string, options: ChatStartOptions) => Promise<boolean>;
};

/** What a screen does to the box a conversation starts from. */
export interface ChatStarterHandle {
  /** Puts `text` in the box in place of what it holds, and focuses it after the words. */
  readonly put: (text: string) => void;
}

export interface ChatStarterProps {
  readonly source: ChatStarterSource;
  /** While a conversation is being started from the box, its send button waits. */
  readonly busy: boolean;
  /** Opens the screen where the models a message may be answered by are added and ordered. */
  readonly onManageModels?: () => void;
  readonly ref?: Ref<ChatStarterHandle>;
}
