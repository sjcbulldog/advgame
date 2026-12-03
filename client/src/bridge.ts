export interface WorldPosition { x: number; y: number; z: number }
export interface RegionData extends WorldPosition { blocks: Uint16Array }
export interface BlockTextureData { id: number; png: Uint8Array; solid?: boolean }
export interface ObjectData extends WorldPosition { id: number; def: number }
export interface InventoryData { id: number; def: number }
export interface EntityTextureData { name: string; type: string; png: Uint8Array }
export interface ActorData extends WorldPosition { id: number; heading: number; walking: boolean }
export interface LoginResult {
  displayName: string;
  position?: WorldPosition & { heading: number };
  regionSize: number;
  radius: number;
  textures: BlockTextureData[];
  entities: EntityTextureData[];
  objects: EntityTextureData[];
}

export interface MoveData extends WorldPosition { heading: number; walking: boolean; report: boolean }

export interface AdvBridge {
  login(login: string, password: string): Promise<LoginResult>;
  move(position: MoveData): Promise<void>;
  hit(position: WorldPosition, item: number): Promise<void>;
  place(position: WorldPosition, item: number, target: WorldPosition): Promise<void>;
  use(position: WorldPosition): Promise<void>;
  hold(item: number): Promise<void>;
  drop(item: number): Promise<void>;
  disconnect(): Promise<void>;
  onRegion(callback: (region: RegionData) => void): () => void;
  onActors(callback: (actors: ActorData[]) => void): () => void;
  onPlayers(callback: (players: ActorData[]) => void): () => void;
  onWorldObjects(callback: (objects: ObjectData[]) => void): () => void;
  onInventory(callback: (items: InventoryData[]) => void): () => void;
  onHeld(callback: (item: number) => void): () => void;
  onTime(callback: (seconds: number) => void): () => void;
  onStatus(callback: (message: string) => void): () => void;
}

declare global {
  interface Window { adv: AdvBridge }
}
