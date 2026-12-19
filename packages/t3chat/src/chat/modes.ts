/**
 * OrangeAgent's approval modes on t3code's runtime-mode control. A conversation's mode is kept on
 * its thread as one of t3code's four RuntimeMode literals, so the copied composer shows and
 * changes it; each stands for one of OrangeAgent's four. Three are named alike (approval-required
 * asks, auto lets a judge decide, full-access never asks); t3code's auto-accept-edits, which
 * OrangeAgent has no use for, stands for read-only, and the composer lists read-only first.
 *
 * A fifth, `edits`, is not OrangeAgent's: an agent that tells an edit to a file from a command
 * (Claude Code's `acceptEdits`) offers it, on a runtime mode added for it (`accept-edits`). A
 * product shows only the modes its transport says it offers, so OrangeAgent's four stay four.
 */
import type { RuntimeMode } from '@t3tools/contracts/providerPolicy.ts';

import type { ChatMode } from './api.ts';

const RUNTIME_MODES: Readonly<Record<ChatMode, RuntimeMode>> = {
  read_only: 'auto-accept-edits',
  ask: 'approval-required',
  edits: 'accept-edits',
  auto: 'auto',
  unrestricted: 'full-access',
};

export const runtimeModeOf = (mode: ChatMode): RuntimeMode => RUNTIME_MODES[mode];

export const chatModeOf = (mode: RuntimeMode): ChatMode =>
  (Object.entries(RUNTIME_MODES) as Array<[ChatMode, RuntimeMode]>).find(([, runtime]) => runtime === mode)?.[0] ?? 'ask';
