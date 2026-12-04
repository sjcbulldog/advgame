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
