import { contextBridge, ipcRenderer } from 'electron';
import type { AdvBridge, RegionData, ActorData, NpcData, SignData, ObjectLabelData, NpcSayData, NpcInventoryData, ChestData, QuestData, ObjectData, InventoryData, StatsData } from './bridge.js';

const bridge: AdvBridge = {
  login: (login, password) => ipcRenderer.invoke('adv:login', login, password),
  move: position => ipcRenderer.invoke('adv:move', position),
  hold: item => ipcRenderer.invoke('adv:hold', item),
  equip: (slot, item) => ipcRenderer.invoke('adv:equip', slot, item),
  drop: item => ipcRenderer.invoke('adv:drop', item),
  respawn: () => ipcRenderer.invoke('adv:respawn'),
  respawnReady: () => ipcRenderer.invoke('adv:respawn-ready'),
  talkNpc: npc => ipcRenderer.invoke('adv:talknpc', npc),
  takeNpcItem: npc => ipcRenderer.invoke('adv:takenpcitem', npc),
  buyNpcItem: (npc, item) => ipcRenderer.invoke('adv:buynpcitem', npc, item),
  giveNpcItem: (npc, item) => ipcRenderer.invoke('adv:givenpcitem', npc, item),
  chestPut: (chest, item) => ipcRenderer.invoke('adv:chestput', chest, item),
  chestTake: (chest, item) => ipcRenderer.invoke('adv:chesttake', chest, item),
  selectQuest: id => ipcRenderer.invoke('adv:selectquest', id),
  endTalk: npc => ipcRenderer.invoke('adv:endtalk', npc),
  onObjectLabels(callback) {
    const handler = (_event: Electron.IpcRendererEvent, labels: ObjectLabelData[]) => callback(labels);
    ipcRenderer.on('adv:objectlabels', handler);
    return () => ipcRenderer.removeListener('adv:objectlabels', handler);
  },
  onNpcSay(callback) {
    const handler = (_event: Electron.IpcRendererEvent, say: NpcSayData) => callback(say);
    ipcRenderer.on('adv:npcsay', handler);
    return () => ipcRenderer.removeListener('adv:npcsay', handler);
  },
  onEndTalk(callback) {
    const handler = (_event: Electron.IpcRendererEvent, npc: number) => callback(npc);
    ipcRenderer.on('adv:end-talk', handler);
    return () => ipcRenderer.removeListener('adv:end-talk', handler);
  },
  onNpcInventory(callback) {
    const handler = (_event: Electron.IpcRendererEvent, inventory: NpcInventoryData) => callback(inventory);
    ipcRenderer.on('adv:npcinventory', handler);
    return () => ipcRenderer.removeListener('adv:npcinventory', handler);
  },
  onChestContents(callback) {
    const handler = (_event: Electron.IpcRendererEvent, chest: ChestData) => callback(chest);
    ipcRenderer.on('adv:chestcontents', handler);
    return () => ipcRenderer.removeListener('adv:chestcontents', handler);
  },
  onQuests(callback) {
    const handler = (_event: Electron.IpcRendererEvent, quests: QuestData[]) => callback(quests);
    ipcRenderer.on('adv:quests', handler);
    return () => ipcRenderer.removeListener('adv:quests', handler);
  },
  onHeld(callback) {
    const handler = (_event: Electron.IpcRendererEvent, item: number) => callback(item);
    ipcRenderer.on('adv:held', handler);
    return () => ipcRenderer.removeListener('adv:held', handler);
  },
  onEquipment(callback) {
    const handler = (_event: Electron.IpcRendererEvent, equipment: Parameters<typeof callback>[0]) => callback(equipment);
    ipcRenderer.on('adv:equipment', handler);
    return () => ipcRenderer.removeListener('adv:equipment', handler);
  },
  hit: (position, item) => ipcRenderer.invoke('adv:hit', position, item),
  attack: target => ipcRenderer.invoke('adv:attack', target),
  place: (position, item, target) => ipcRenderer.invoke('adv:place', position, item, target),
  use: position => ipcRenderer.invoke('adv:use', position),
  placeSign: (item, sign) => ipcRenderer.invoke('adv:placesign', item, sign),
  hitSign: (id, item) => ipcRenderer.invoke('adv:hitsign', id, item),
  disconnect: () => ipcRenderer.invoke('adv:disconnect'),
  onActors(callback) {
    const handler = (_event: Electron.IpcRendererEvent, actors: ActorData[]) => callback(actors);
    ipcRenderer.on('adv:actors', handler);
    return () => ipcRenderer.removeListener('adv:actors', handler);
  },
  onBears(callback) {
    const handler = (_event: Electron.IpcRendererEvent, actors: ActorData[]) => callback(actors);
    ipcRenderer.on('adv:bears', handler);
    return () => ipcRenderer.removeListener('adv:bears', handler);
  },
  onSnakes(callback) {
    const handler = (_event: Electron.IpcRendererEvent, actors: ActorData[]) => callback(actors);
    ipcRenderer.on('adv:snakes', handler);
    return () => ipcRenderer.removeListener('adv:snakes', handler);
  },
  onScorpions(callback) {
    const handler = (_event: Electron.IpcRendererEvent, actors: ActorData[]) => callback(actors);
    ipcRenderer.on('adv:scorpions', handler);
    return () => ipcRenderer.removeListener('adv:scorpions', handler);
  },
  onPlayers(callback) {
    const handler = (_event: Electron.IpcRendererEvent, players: ActorData[]) => callback(players);
    ipcRenderer.on('adv:players', handler);
    return () => ipcRenderer.removeListener('adv:players', handler);
  },
  onNpcs(callback) {
    const handler = (_event: Electron.IpcRendererEvent, npcs: NpcData[]) => callback(npcs);
    ipcRenderer.on('adv:npcs', handler);
    return () => ipcRenderer.removeListener('adv:npcs', handler);
  },
  onSigns(callback) {
    const handler = (_event: Electron.IpcRendererEvent, signs: SignData[]) => callback(signs);
    ipcRenderer.on('adv:signs', handler);
    return () => ipcRenderer.removeListener('adv:signs', handler);
  },
  onWorldObjects(callback) {
    const handler = (_event: Electron.IpcRendererEvent, objects: ObjectData[]) => callback(objects);
    ipcRenderer.on('adv:worldobjects', handler);
    return () => ipcRenderer.removeListener('adv:worldobjects', handler);
  },
  onInventory(callback) {
    const handler = (_event: Electron.IpcRendererEvent, items: InventoryData[]) => callback(items);
    ipcRenderer.on('adv:inventory', handler);
    return () => ipcRenderer.removeListener('adv:inventory', handler);
  },
  onRegion(callback) {
    const handler = (_event: Electron.IpcRendererEvent, region: RegionData) => callback(region);
    ipcRenderer.on('adv:region', handler);
    return () => ipcRenderer.removeListener('adv:region', handler);
  },
  onTime(callback) {
    const handler = (_event: Electron.IpcRendererEvent, seconds: number) => callback(seconds);
    ipcRenderer.on('adv:time', handler);
    return () => ipcRenderer.removeListener('adv:time', handler);
  },
  onStats(callback) {
    const handler = (_event: Electron.IpcRendererEvent, stats: StatsData) => callback(stats);
    ipcRenderer.on('adv:stats', handler);
    return () => ipcRenderer.removeListener('adv:stats', handler);
  },
  onGold(callback) {
    const handler = (_event: Electron.IpcRendererEvent, drops: Parameters<typeof callback>[0]) => callback(drops);
    ipcRenderer.on('adv:gold', handler);
    return () => ipcRenderer.removeListener('adv:gold', handler);
  },
  onProgression(callback) {
    const handler = (_event: Electron.IpcRendererEvent, progression: Parameters<typeof callback>[0]) => callback(progression);
    ipcRenderer.on('adv:progression', handler);
    return () => ipcRenderer.removeListener('adv:progression', handler);
  },
  onCombatResult(callback) {
    const handler = (_event: Electron.IpcRendererEvent, result: Parameters<typeof callback>[0]) => callback(result);
    ipcRenderer.on('adv:combat-result', handler);
    return () => ipcRenderer.removeListener('adv:combat-result', handler);
  },
  onCombatEvent(callback) {
    const handler = (_event: Electron.IpcRendererEvent, event: Parameters<typeof callback>[0]) => callback(event);
    ipcRenderer.on('adv:combat-event', handler);
    return () => ipcRenderer.removeListener('adv:combat-event', handler);
  },
  onCombatHealth(callback) {
    const handler = (_event: Electron.IpcRendererEvent, health: Parameters<typeof callback>[0]) => callback(health);
    ipcRenderer.on('adv:combat-health', handler);
    return () => ipcRenderer.removeListener('adv:combat-health', handler);
  },
  onMobDefeated(callback) {
    const handler = (_event: Electron.IpcRendererEvent, defeat: Parameters<typeof callback>[0]) => callback(defeat);
    ipcRenderer.on('adv:mob-defeated', handler);
    return () => ipcRenderer.removeListener('adv:mob-defeated', handler);
  },
  onRespawn(callback) {
    const handler = (_event: Electron.IpcRendererEvent, position: Parameters<typeof callback>[0]) => callback(position);
    ipcRenderer.on('adv:respawned', handler);
    return () => ipcRenderer.removeListener('adv:respawned', handler);
  },
  onRespawnFailed(callback) {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('adv:respawn-failed', handler);
    return () => ipcRenderer.removeListener('adv:respawn-failed', handler);
  },
  onStatus(callback) {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('adv:status', handler);
    return () => ipcRenderer.removeListener('adv:status', handler);
  }
};
contextBridge.exposeInMainWorld('adv', bridge);
