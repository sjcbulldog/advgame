import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { encodeTextures, encodeEntities, MAX_TEXTURE_BYTES, MAX_TEXTURES, type BlockTexture, type EntityTexture } from '@adv/protocol';

const defaultManifest = fileURLToPath(new URL('../../resources/adv.json', import.meta.url));

export async function loadTextures(filename = defaultManifest): Promise<{ blocks: BlockTexture[]; entities: EntityTexture[] }> {
  const manifestPath = await realpath(filename);
  if ((await stat(manifestPath)).size > 64 * 1024) throw new Error('Block manifest is too large');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.blocks) || manifest.blocks.length < 1 || manifest.blocks.length > MAX_TEXTURES) {
    throw new Error('Invalid block manifest');
  }
  const directory = path.dirname(manifestPath);
  const textures: BlockTexture[] = [];
  const generated = new Map<number, string>([[0, 'grass'], [1, 'dirt'], [2, 'stone']]);
  async function loadImage(image: string, width: number): Promise<Buffer> {
    if (typeof image !== 'string' || path.basename(image) !== image || !/^[a-zA-Z0-9._-]+\.png$/i.test(image)) {
      throw new Error('Invalid texture path');
    }
    const imagePath = await realpath(path.join(directory, image));
    if (path.dirname(imagePath) !== directory) throw new Error('Texture must be in the manifest directory');
    if ((await stat(imagePath)).size > MAX_TEXTURE_BYTES) throw new Error('Texture is too large');
    const png = await readFile(imagePath);
    if (png.length < 24 || !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== 32) {
      throw new Error(`Invalid ${width}x32 PNG texture: ${image}`);
    }
    PNG.sync.read(png, { checkCRC: true });
    return png;
  }
  for (const block of manifest.blocks) {
    if (!block || typeof block.name !== 'string' || !block.name) {
      throw new Error('Invalid block definition');
    }
    if (generated.has(block.id) && generated.get(block.id) !== block.name) {
      throw new Error(`Unexpected name for generated block type ${block.id}`);
    }
    textures.push({ id: block.id, png: await loadImage(block.image, 192) });
  }
  encodeTextures(textures);
  for (const id of [0, 1, 2]) {
    if (!textures.some(texture => texture.id === id)) throw new Error(`Missing generated block type ${id}`);
  }
  if (!Array.isArray(manifest.entities) || manifest.entities.length < 1 || manifest.entities.length > MAX_TEXTURES) {
    throw new Error('Invalid entity manifest');
  }
  const entities: EntityTexture[] = [];
  for (const entity of manifest.entities) {
    if (!entity || typeof entity.name !== 'string' || typeof entity.type !== 'string') {
      throw new Error('Invalid entity definition');
    }
    entities.push({ name: entity.name, type: entity.type, png: await loadImage(entity.image, 128) });
  }
  encodeEntities(entities);
  if (!entities.some(entity => entity.name === 'player' && entity.type === 'human')) {
    throw new Error('Missing human player entity');
  }
  return { blocks: textures, entities };
}
