import type { Equipment, EquipmentSlot } from '@adv/world';
export type { Equipment, EquipmentSlot };

export interface StatsData {
  strength: number; dexterity: number; constitution: number; intelligence: number; wisdom: number; charisma: number;
  health: number; maxHealth: number; gold: number;
}
export interface WorldPosition { x: number; y: number; z: number }
export interface RegionData extends WorldPosition { blocks: Uint16Array }
export interface BlockTextureData { id: number; png: Uint8Array; solid?: boolean; equip?: EquipmentSlot; tools?: string }
export interface ObjectData extends WorldPosition { id: number; def: number }
export interface GoldData extends WorldPosition { id: number; amount: number }
export interface ProgressionData { xp: number; level: number }
export interface InventoryData { id: number; def: number }
export interface EntityTextureData { name: string; type: string; png: Uint8Array; equip?: EquipmentSlot; tools?: string; strength?: number }
export interface ObjectTextureData extends EntityTextureData { id: number }
export interface ActorData extends WorldPosition { id: number; heading: number; walking: boolean }
export interface CombatTargetData { kind: 1 | 2 | 3 | 4 | 5; id: number }
export interface CombatResultData extends CombatTargetData { hit: boolean; critical: boolean; damage: number; health: number; maxHealth: number }
export interface CombatEventData { attacker: CombatTargetData; result: CombatResultData; role: 0 | 1 | 2 }
export interface CombatHealthData extends CombatTargetData { health: number; maxHealth: number }
export interface MobDefeatedData extends CombatTargetData { name: string; gold: number }
export interface NpcData extends ActorData { entity: number }
// A sign's (x, y, z) is its bottom-left empty cell; face is its outward normal (0 +z, 1 +x, 2 -z, 3 -x).
export interface SignData extends WorldPosition { id: number; face: number; width: number; height: number; text: string }
export interface ObjectLabelData { id: number; text: string }
export interface NpcSayData { npc: number; offer: boolean; text: string }
export interface NpcInventoryData { npc: number; items: { id: number; def: number; cost: number; name: string }[] }
// The contents of an open chest; open is false once the chest is gone and its panel should close.
export interface ChestData extends WorldPosition { open: boolean; items: { id: number; def: number; label?: string }[] }
export interface QuestData { id: number; name: string; active: boolean; completed: boolean; step: string; progress: number; target?: { x: number; z: number }; recentSteps?: string[] }
export interface LoginResult {
  displayName: string;
  position?: WorldPosition & { heading: number };
  regionSize: number;
  radius: number;
  textures: BlockTextureData[];
  entities: EntityTextureData[];
  objects: ObjectTextureData[];
}

export interface MoveData extends WorldPosition { heading: number; walking: boolean; report: boolean }

export interface AdvBridge {
  login(login: string, password: string): Promise<LoginResult>;
  move(position: MoveData): Promise<void>;
  hit(position: WorldPosition, item: number): Promise<void>;
  attack(target: CombatTargetData): Promise<void>;
  place(position: WorldPosition, item: number, target: WorldPosition): Promise<void>;
  use(position: WorldPosition): Promise<void>;
  placeSign(item: number, sign: Omit<SignData, 'id'>): Promise<void>;
  hitSign(id: number, item: number): Promise<void>;
  hold(item: number): Promise<void>;
  equip(slot: EquipmentSlot, item: number): Promise<void>;
  talkNpc(npc: number): Promise<void>;
  takeNpcItem(npc: number): Promise<void>;
  buyNpcItem(npc: number, item: number): Promise<void>;
  giveNpcItem(npc: number, item: number): Promise<void>;
  chestPut(chest: WorldPosition, item: number): Promise<void>;
  chestTake(chest: WorldPosition, item: number): Promise<void>;
  selectQuest(id: number): Promise<void>;
  endTalk(npc: number): Promise<void>;
  drop(item: number): Promise<void>;
  respawn(): Promise<void>;
  respawnReady(): Promise<void>;
  disconnect(): Promise<void>;
  onRegion(callback: (region: RegionData) => void): () => void;
  onActors(callback: (actors: ActorData[]) => void): () => void;
  onBears(callback: (actors: ActorData[]) => void): () => void;
  onSnakes(callback: (actors: ActorData[]) => void): () => void;
  onScorpions(callback: (actors: ActorData[]) => void): () => void;
  onPlayers(callback: (players: ActorData[]) => void): () => void;
  onNpcs(callback: (npcs: NpcData[]) => void): () => void;
  onSigns(callback: (signs: SignData[]) => void): () => void;
  onObjectLabels(callback: (labels: ObjectLabelData[]) => void): () => void;
  onNpcSay(callback: (say: NpcSayData) => void): () => void;
  onEndTalk(callback: (npc: number) => void): () => void;
  onNpcInventory(callback: (inventory: NpcInventoryData) => void): () => void;
  onChestContents(callback: (chest: ChestData) => void): () => void;
  onQuests(callback: (quests: QuestData[]) => void): () => void;
  onWorldObjects(callback: (objects: ObjectData[]) => void): () => void;
  onInventory(callback: (items: InventoryData[]) => void): () => void;
  onHeld(callback: (item: number) => void): () => void;
  onEquipment(callback: (equipment: Equipment) => void): () => void;
  onTime(callback: (seconds: number) => void): () => void;
  onStats(callback: (stats: StatsData) => void): () => void;
  onGold(callback: (drops: GoldData[]) => void): () => void;
  onProgression(callback: (progression: ProgressionData) => void): () => void;
  onCombatResult(callback: (result: CombatResultData) => void): () => void;
  onCombatEvent(callback: (event: CombatEventData) => void): () => void;
  onCombatHealth(callback: (health: CombatHealthData[]) => void): () => void;
  onMobDefeated(callback: (defeat: MobDefeatedData) => void): () => void;
  onRespawn(callback: (position: WorldPosition & { heading: number }) => void): () => void;
  onRespawnFailed(callback: (message: string) => void): () => void;
  onStatus(callback: (message: string) => void): () => void;
}

declare global {
  interface Window { adv: AdvBridge }
}
