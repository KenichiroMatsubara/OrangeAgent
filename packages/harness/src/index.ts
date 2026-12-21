/**
 * What every agent OrangeAgent runs follows, wherever it runs: its own engine
 * on the Worker and Claude Code on the desktop. Each rule here reads no
 * message of either and imports nothing, so both apply it to what they hold.
 */
export {
  CARRY_LABELS,
  CARRY_LEVELS,
  DEFAULT_CARRY,
  OPENING_CHARACTERS,
  carryFilesNote,
  carryKeeps,
  carryOpening,
  isCarryLevel,
} from './carry';
export type { CarryKept, CarryLevel, CarryPart } from './carry';
