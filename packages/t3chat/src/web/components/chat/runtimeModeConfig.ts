import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contractLabels.ts";
import { msg } from "gt-react";
import type { ManagedPolicySummary, RuntimeMode } from "@t3tools/contracts";
import { m, type MessageResolver } from "~/i18n/messages";
import { chatModeOf } from "../../../chat/modes.ts";
import { chatWords } from "../../../chat/words.ts";
import {
  type LucideIcon,
  FilePenLineIcon,
  LockIcon,
  PenLineIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react";

/**
 * One mode as the composer shows it. Its words are OrangeAgent's unless the product showing the
 * chat gave its own (chat/words.ts), read each time they are shown, since a product hands its
 * words over after this module is loaded.
 */
const worded = (
  runtime: RuntimeMode,
  label: string,
  description: string,
  icon: LucideIcon,
): { label: string; description: string; icon: LucideIcon } => ({
  get label() {
    return chatWords().modes?.[chatModeOf(runtime)]?.label ?? label;
  },
  get description() {
    return chatWords().modes?.[chatModeOf(runtime)]?.description ?? description;
  },
  icon,
});

// The chat's approval modes on the runtime modes (chat/modes.ts), read-only first. A product offers
// the ones it has: OrangeAgent four of them, and an agent that tells edits from commands all five.
export const runtimeModeConfig: Record<
  RuntimeMode,
  { label: string; description: string; icon: LucideIcon }
> = {
  "auto-accept-edits": worded("auto-accept-edits", "読み取りのみ", "書き込むツールを使いません。", LockIcon),
  "approval-required": worded(
    "approval-required",
    "要承認",
    "書き込む前に毎回確認します。ページを開いて読むだけなら確認しません。",
    PenLineIcon,
  ),
  "accept-edits": worded(
    "accept-edits",
    "編集は自動",
    "ファイルの編集は確認せずに行い、ほかは確認します。",
    FilePenLineIcon,
  ),
  auto: worded("auto", "自動", "危ない書き込みだけ確認します。判定できないときも確認します。", ShieldCheckIcon),
  // An open lock reads like a closed one at small sizes; a crossed shield does not.
  "full-access": worded("full-access", "無制限", "確認せずに書き込みます。", ShieldOffIcon),
};

export const runtimeModeOptions = Object.keys(runtimeModeConfig) as RuntimeMode[];

/** The modes a provider supports (all when it reports none) and the mode a thread really runs in. */
export function resolveCompatibleRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
) {
  const modes =
    supportedRuntimeModes && supportedRuntimeModes.length > 0
      ? runtimeModeOptions.filter((mode) => supportedRuntimeModes.includes(mode))
      : runtimeModeOptions;
  return { modes, mode: modes.includes(runtimeMode) ? runtimeMode : (modes[0] ?? runtimeMode) };
}

export function resolveRuntimeModeOption(
  mode: RuntimeMode,
  resolve: MessageResolver = m,
): {
  mode: RuntimeMode;
  label: string;
  description: string;
  icon: LucideIcon;
  disabledReason?: string;
} {
  const config = runtimeModeConfig[mode];
  return {
    mode,
    ...config,
    label: resolve(config.label),
    description: resolve(config.description),
  };
}

/** Why `mode` is unavailable under `managedPolicy`, or undefined when it is allowed. */
export function runtimeModeDenial(
  managedPolicy: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
  resolve: MessageResolver = m,
) {
  const ceiling = managedPolicy?.limits?.maxRuntimeMode;
  if (ceiling === undefined || managedRuntimeModeDenial(managedPolicy, mode) === undefined) {
    return undefined;
  }
  return resolve(
    msg("{organization} limits threads to {mode}.", {
      organization: managedPolicy!.organization,
      mode: resolve(runtimeModeConfig[ceiling].label),
    }),
  );
}

export function resolveRuntimeModeOptions(
  modes: ReadonlyArray<RuntimeMode>,
  managedPolicy: ManagedPolicySummary | undefined,
  resolve: MessageResolver = m,
) {
  return modes.map((mode) => {
    const option = resolveRuntimeModeOption(mode, resolve);
    const disabledReason = runtimeModeDenial(managedPolicy, mode, resolve);
    return disabledReason === undefined ? option : { ...option, disabledReason };
  });
}
