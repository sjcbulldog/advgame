export const REGION_SIZE = 16;
export const REGION_VOLUME = REGION_SIZE ** 3;
export const EMPTY = 65535;
export const EQUIPMENT_SLOTS = Object.freeze(['head', 'hands', 'torso', 'trunk', 'feet']);

export function emptyEquipment() {
  return Object.fromEntries(EQUIPMENT_SLOTS.map(slot => [slot, 0]));
}
export const TORCH_BASE = 33;
export const TORCH_TYPES = 4;

export function isTorch(type) {
  return Number.isInteger(type) && type >= TORCH_BASE && type < TORCH_BASE + TORCH_TYPES;
}

export function torchNormal(type) {
  if (!isTorch(type)) throw new TypeError('Invalid torch block');
  return [{ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 },
    { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }][type - TORCH_BASE];
}

// A bed is two adjacent floor cells of types BED_BASE..BED_BASE+7; the offset holds head (1), axis (2: 0 x, 1 z)
// and headPositive (4: the head end lies toward +axis) bits.
export const BED_BASE = 37;
export const BED_TYPES = 8;

export function isBed(type) {
  return Number.isInteger(type) && type >= BED_BASE && type < BED_BASE + BED_TYPES;
}

export function bedType(head, axis, headPositive) {
  if (axis !== 0 && axis !== 1) throw new TypeError('Invalid bed axis');
  return BED_BASE + Number(Boolean(head)) + 2 * axis + 4 * Number(Boolean(headPositive));
}

export function bedParts(type) {
  if (!isBed(type)) throw new TypeError('Invalid bed block');
  const bits = type - BED_BASE;
  return { head: Boolean(bits & 1), axis: (bits >> 1) & 1, headPositive: Boolean(bits & 4) };
}

// The other half of the bed whose cell of the given type is at p.
export function bedPartner(type, p) {
  const { head, axis, headPositive } = bedParts(type);
  const step = head === headPositive ? -1 : 1;
  return { x: p.x + (axis === 0 ? step : 0), y: p.y, z: p.z + (axis === 1 ? step : 0) };
}

// A chest is a solid block of type CHEST_BASE + face; its front (with the latch) faces +x, -x, +z or -z.
export const CHEST_BASE = 45;
export const CHEST_TYPES = 4;

export function isChest(type) {
  return Number.isInteger(type) && type >= CHEST_BASE && type < CHEST_BASE + CHEST_TYPES;
}

export function chestType(face) {
  if (!Number.isInteger(face) || face < 0 || face >= CHEST_TYPES) throw new TypeError('Invalid chest face');
  return CHEST_BASE + face;
}

// The tool type that breaks each block type; blocks without one cannot be mined.
// Grass, dirt, sand and snow: shovel. Trees, bushes and wood: axe. Stone, gems and bricks: pickaxe.
// Windows, doors (12-27), beds and chests: hammer.
const BLOCK_TOOL_LIST = [
  [0, 'shovel'], [1, 'shovel'], [28, 'shovel'], [30, 'shovel'],
  [3, 'axe'], [4, 'axe'], [6, 'axe'], [8, 'axe'], [9, 'axe'], [10, 'axe'], [29, 'axe'],
  [2, 'pickaxe'], [11, 'pickaxe'], [31, 'pickaxe'], [32, 'pickaxe'],
  [7, 'hammer'],
  ...Array.from({ length: 16 }, (_, i) => [12 + i, 'hammer']),
  ...Array.from({ length: BED_TYPES }, (_, i) => [BED_BASE + i, 'hammer']),
  ...Array.from({ length: CHEST_TYPES }, (_, i) => [CHEST_BASE + i, 'hammer'])
];
export const BLOCK_TOOLS = new Map(BLOCK_TOOL_LIST);

export function blockTool(type) {
  return BLOCK_TOOLS.get(type);
}
function coordinate(value) {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError('Coordinates must be safe integers');
  }
  return value;
}

function key(x, y, z) {
  return `${coordinate(x)},${coordinate(y)},${coordinate(z)}`;
}

export class World {
  #blocks = new Map();

  set(x, y, z, type) {
    const position = key(x, y, z);
    if (!Number.isSafeInteger(type) || type < 0) {
      throw new TypeError('Block type must be a non-negative safe integer');
    }
    this.#blocks.set(position, { x, y, z, type });
    return this;
  }

  get(x, y, z) {
    return this.#blocks.get(key(x, y, z))?.type;
  }

  delete(x, y, z) {
    return this.#blocks.delete(key(x, y, z));
  }

  get size() {
    return this.#blocks.size;
  }

  *[Symbol.iterator]() {
    for (const block of this.#blocks.values()) {
      yield { ...block };
    }
  }

  toJSON() {
    return { blocks: [...this] };
  }

  static fromJSON(data) {
    if (!data || !Array.isArray(data.blocks)) {
      throw new TypeError('World data must contain a blocks array');
    }
    const world = new World();
    for (const block of data.blocks) {
      if (!block || typeof block !== 'object') {
        throw new TypeError('Each block must be an object');
      }
      world.set(block.x, block.y, block.z, block.type);
    }
    return world;
  }
}
