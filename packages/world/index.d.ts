export declare const REGION_SIZE = 16;
export declare const REGION_VOLUME: number;
export declare const EMPTY = 65535;
export declare const EQUIPMENT_SLOTS: readonly ['head', 'hands', 'torso', 'trunk', 'feet'];
export type EquipmentSlot = typeof EQUIPMENT_SLOTS[number];
export type Equipment = Record<EquipmentSlot, number>;
export declare function emptyEquipment(): Equipment;
export declare const TORCH_BASE = 33;
export declare const TORCH_TYPES = 4;
export declare function isTorch(type: number): boolean;
export declare function torchNormal(type: number): Position;

export interface Position {
  x: number;
  y: number;
  z: number;
}

export interface Region extends Position {
  blocks: Uint16Array;
}

export interface Block {
  x: number;
  y: number;
  z: number;
  type: number;
}

export interface WorldData {
  blocks: Block[];
}

export declare class World implements Iterable<Block> {
  readonly size: number;
  set(x: number, y: number, z: number, type: number): this;
  get(x: number, y: number, z: number): number | undefined;
  delete(x: number, y: number, z: number): boolean;
  [Symbol.iterator](): IterableIterator<Block>;
  toJSON(): WorldData;
  static fromJSON(data: WorldData): World;
}
