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
export declare const BED_BASE = 37;
export declare const BED_TYPES = 8;
export interface BedParts { head: boolean; axis: number; headPositive: boolean }
export declare function isBed(type: number): boolean;
export declare function bedType(head: boolean, axis: number, headPositive: boolean): number;
export declare function bedParts(type: number): BedParts;
export declare function bedPartner(type: number, p: Position): Position;
export declare const CHEST_BASE = 45;
export declare const CHEST_TYPES = 4;
export declare function isChest(type: number): boolean;
export declare function chestType(face: number): number;
export declare function matchesTool(tools: string | undefined, type: string | undefined): boolean;
export declare function blockTools(type: number, blocks: readonly { id: number; tools?: string }[],
  objects: readonly { type: string; tools?: string }[]): string | undefined;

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
