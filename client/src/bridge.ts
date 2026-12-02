export interface WorldPosition { x: number; y: number; z: number }
export interface RegionData extends WorldPosition { blocks: Uint16Array }
export interface BlockTextureData { id: number; png: Uint8Array }
export interface EntityTextureData { name: string; type: string; png: Uint8Array }
export interface ActorData extends WorldPosition { id: number; heading: number; walking: boolean }
export interface LoginResult {
  displayName: string;
  regionSize: number;
  radius: number;
  textures: BlockTextureData[];
  entities: EntityTextureData[];
}

export interface AdvBridge {
  login(login: string, password: string): Promise<LoginResult>;
  move(position: WorldPosition): Promise<void>;
  disconnect(): Promise<void>;
  onRegion(callback: (region: RegionData) => void): () => void;
  onActors(callback: (actors: ActorData[]) => void): () => void;
  onStatus(callback: (message: string) => void): () => void;
}

declare global {
  interface Window { adv: AdvBridge }
}
