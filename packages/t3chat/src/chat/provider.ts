/**
 * The one provider the copied composer offers: OrangeAgent itself. t3code's composer sends nothing
 * unless a ready provider instance answers the thread's model selection, and every conversation
 * the Worker writes names the instance `orangeagent` (apps/worker/src/timeline.ts). Which model
 * answers is the Account's AI Connection's concern, chosen on the Worker.
 */
import { DEFAULT_UNIFIED_SETTINGS, ProviderDriverKind, ProviderInstanceId, type RuntimeMode, type ServerProvider } from '@t3tools/contracts';
import type { UnifiedSettings } from '@t3tools/contracts/settings.ts';

import type { ChatCommand } from './api.ts';

// The id every conversation's events were written with; kept as it was before the product was renamed, because they are stored.
export const ORANGEAGENT_INSTANCE = 'flarechat';

const instanceId = ProviderInstanceId.make(ORANGEAGENT_INSTANCE);
const driver = ProviderDriverKind.make(ORANGEAGENT_INSTANCE);

const ORANGEAGENT_PROVIDER: ServerProvider = {
  instanceId,
  driver,
  displayName: 'OrangeAgent',
  showInteractionModeToggle: false,
  supportsConversationRollback: false,
  enabled: true,
  installed: true,
  version: null,
  status: 'ready',
  auth: { status: 'authenticated' },
  checkedAt: '1970-01-01T00:00:00.000Z',
  models: [{ slug: ORANGEAGENT_INSTANCE, name: 'OrangeAgent', isCustom: false, isDefault: true, capabilities: null }],
  slashCommands: [],
  skills: [],
};

/** The provider offering exactly `modes`, which the composer lists as its approval modes, and `commands`, which it offers when `/` is typed. */
export const orangeagentProvider = (modes: ReadonlyArray<RuntimeMode>, commands: ReadonlyArray<ChatCommand> = []): ServerProvider => ({
  ...ORANGEAGENT_PROVIDER,
  supportedRuntimeModes: [...modes],
  slashCommands: commands.flatMap((command) => {
    const name = command.name.trim();
    const description = command.description?.trim();
    const hint = command.hint?.trim();
    return name ? [{ name, ...(description ? { description } : {}), ...(hint ? { input: { hint } } : {}) }] : [];
  }),
});

/** t3code's defaults, with the OrangeAgent instance turned on: an instance no setting names is off unless it is one of t3code's own. */
export const ORANGEAGENT_SETTINGS: UnifiedSettings = {
  ...DEFAULT_UNIFIED_SETTINGS,
  providerInstances: { ...DEFAULT_UNIFIED_SETTINGS.providerInstances, [instanceId]: { driver, enabled: true } },
};
