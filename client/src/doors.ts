// Must match the door block types in @adv/protocol (DOOR_BASE and the top, axis, open and edge bits).
export const DOOR_BASE = 12;
export const isDoor = (type: number): boolean => type >= DOOR_BASE && type < DOOR_BASE + 16;
export const doorParts = (type: number): { top: boolean; axis: number; open: boolean; edge: number } =>
  ({ top: Boolean((type - DOOR_BASE) & 1), axis: ((type - DOOR_BASE) >> 1) & 1, open: Boolean((type - DOOR_BASE) & 4), edge: ((type - DOOR_BASE) >> 3) & 1 });
