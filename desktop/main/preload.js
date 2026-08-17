/**
 * Preload bridge: exposes the activity stream frames, cursor-tracking frames,
 * config access, and window-drag IPC to the renderer through contextBridge.
 * The renderer stays sandboxed; drag is manual (pointer events → IPC →
 * win.setPosition), avoiding the system blue border that
 * `-webkit-app-region: drag` draws on hover.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshPet', {
  /** DSH web origin (host API base) injected by the main process. */
  dshOrigin: process.env.DSH_ORIGIN || 'http://127.0.0.1:3080',
  /** Renderer config (size, active pet id, interaction toggles) from the main process. */
  config: {
    spriteW: Number(process.env.PET_SPRITE_W) || 177,
    spriteH: Number(process.env.PET_SPRITE_H) || 200,
    petId: process.env.PET_ID || '',
    interactions: (() => {
      try {
        return JSON.parse(process.env.PET_INTERACTIONS || '{}')
      } catch {
        return {}
      }
    })(),
  },
  /** Subscribe to activity frames pushed by the main process. */
  onFrame: (callback) => {
    const listener = (_event, frame) => callback(frame)
    ipcRenderer.on('pet:frame', listener)
    return () => ipcRenderer.removeListener('pet:frame', listener)
  },
  /** Subscribe to cursor-tracking frames (offset/angle/distance from window center). */
  onPointer: (callback) => {
    const listener = (_event, point) => callback(point)
    ipcRenderer.on('pet:pointer', listener)
    return () => ipcRenderer.removeListener('pet:pointer', listener)
  },
  /** Subscribe to config updates that do not require a reload. */
  onConfig: (callback) => {
    const listener = (_event, config) => callback(config)
    ipcRenderer.on('pet:config', listener)
    return () => ipcRenderer.removeListener('pet:config', listener)
  },
  /** Read the current standalone config. */
  getConfig: () => ipcRenderer.invoke('pet:get-config'),
  /** Persist a config patch and apply it to the live window. */
  saveConfig: (patch) => ipcRenderer.invoke('pet:save-config', patch),
  /** Ask the main process to open the settings window. */
  openSettings: () => ipcRenderer.send('pet:open-settings'),
  /** Ask the main process to show the native context menu at the cursor. */
  showContextMenu: () => ipcRenderer.send('pet:show-context-menu'),
  /** Move the window by a relative delta (manual drag). */
  dragMove: (dx, dy) => ipcRenderer.send('pet:drag-move', { dx, dy }),
  /** Drag finished. */
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
})
