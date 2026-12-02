import { contextBridge, ipcRenderer } from 'electron';
import type { AdvBridge, RegionData, ActorData } from './bridge.js';

const bridge: AdvBridge = {
  login: (login, password) => ipcRenderer.invoke('adv:login', login, password),
  move: position => ipcRenderer.invoke('adv:move', position),
  disconnect: () => ipcRenderer.invoke('adv:disconnect'),
  onActors(callback) {
    const handler = (_event: Electron.IpcRendererEvent, actors: ActorData[]) => callback(actors);
    ipcRenderer.on('adv:actors', handler);
    return () => ipcRenderer.removeListener('adv:actors', handler);
  },
  onRegion(callback) {
    const handler = (_event: Electron.IpcRendererEvent, region: RegionData) => callback(region);
    ipcRenderer.on('adv:region', handler);
    return () => ipcRenderer.removeListener('adv:region', handler);
  },
  onStatus(callback) {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('adv:status', handler);
    return () => ipcRenderer.removeListener('adv:status', handler);
  }
};
contextBridge.exposeInMainWorld('adv', bridge);
