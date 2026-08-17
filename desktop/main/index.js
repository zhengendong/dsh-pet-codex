/**
 * dsh-pet-codex desktop main — the minimal floating pet window: transparent,
 * always-on-top, draggable sprite, SSE-driven animation, cursor tracking for
 * the look-at interaction, and a standalone config file. Launched by the host
 * plugin. No tray, no menu, no title, no web UI.
 */
const { app, BrowserWindow, screen, ipcMain, Menu } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

// The stray light-blue bar on the transparent window is a GPU-compositor
// artifact: capturePage forces a recomposite and it vanishes, then it
// reappears when the compositor idles. Software rendering avoids that
// compositor path entirely.
app.disableHardwareAcceleration()

const DSH_ORIGIN = process.env.DSH_ORIGIN || 'http://127.0.0.1:3080'
const DSH_HOME = process.env.DSH_HOME || process.env.USERPROFILE || '.'

/* ---- standalone config ($DSH_HOME/dsh-pet/config.json) ---- */

const CONFIG_DIR = path.join(DSH_HOME, 'dsh-pet')
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json')

const DEFAULT_CONFIG = {
  enabled: true,
  size: 200,
  petId: '',
  name: '桌面宠物',
  alwaysOnTop: true,
  rememberPosition: false,
  interactions: { look: true, wave: true, click: true },
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_CONFIG }
    const merged = { ...DEFAULT_CONFIG, ...parsed }
    merged.interactions = { ...DEFAULT_CONFIG.interactions, ...(parsed.interactions ?? {}) }
    return merged
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function saveConfig(config) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true })
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, undefined, 2) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

const config = loadConfig()
const PET_SIZE = Number(config.size) || 200
const SCALE = PET_SIZE / 208
const SPRITE_W = Math.round(192 * SCALE)
const SPRITE_H = Math.round(208 * SCALE)
// Transparent band above the sprite for the status bubble; the sprite itself
// stays anchored to the bottom of the window.
const BUBBLE_BAND = 44
process.env.PET_SPRITE_W = String(SPRITE_W)
process.env.PET_SPRITE_H = String(SPRITE_H)
// The host already resolved the pet id against the live roster and passed it
// as PET_ID; the config file only fills in when the env value is absent.
process.env.PET_ID = process.env.PET_ID || config.petId || ''
process.env.PET_INTERACTIONS = JSON.stringify(config.interactions)

let win = null
let pointerTimer = null
let settingsWin = null
let watchTimer = null
/** Last size/pet actually applied to the window (drives reload decisions). */
let appliedSize = 0
let appliedPetId = ''

function createWindow() {
  // Safety net: if the config says the pet is off (e.g. the host spawned us
  // before a web toggle landed), do not show a window — the web settings
  // panel is the only way back on.
  if (config.enabled === false) {
    app.quit()
    return
  }
  appliedSize = config.size
  appliedPetId = config.petId
  const display = screen.getPrimaryDisplay().workArea
  const x = config.rememberPosition && config.position
    ? Math.round(config.position.x)
    : display.x + Math.round(display.width / 2 - SPRITE_W / 2)
  const y = config.rememberPosition && config.position
    ? Math.round(config.position.y)
    : display.y + Math.round(display.height / 2 - (SPRITE_H + BUBBLE_BAND) / 2)
  win = new BrowserWindow({
    x,
    y,
    width: SPRITE_W,
    height: SPRITE_H + BUBBLE_BAND,
    transparent: true,
    frame: false,
    // Tool-window type: no minimize/maximize buttons (Windows 11 draws the
    // blue control cluster on frameless windows that carry those style bits).
    type: 'toolbar',
    backgroundColor: '#00000000',
    alwaysOnTop: config.alwaysOnTop,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    title: '',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  // The window stays visually fully present (only its background is
  // transparent); a stale saved opacity value must never hide the pet.
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setTitle('')
  win.setMenu(null)
  win.setMenuBarVisibility(false)
  win.removeMenu?.()
  win.on('page-title-updated', (event) => { event.preventDefault() })
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))

  // Debug hook: when PET_CAPTURE_DIR is set, capture the window contents at
  // 1s/3s/5s after load to inspect rendering off-screen, and auto-open the
  // settings window to capture it too.
  const captureDir = process.env.PET_CAPTURE_DIR
  if (captureDir) {
    for (const delay of [1000, 3000, 5000]) {
      setTimeout(() => {
        if (win === null || win.isDestroyed()) return
        win.webContents.capturePage().then((image) => {
          const fs = require('node:fs')
          const out = path.join(captureDir, `pet-capture-${delay}.png`)
          fs.writeFileSync(out, image.toPNG())
          console.log(`captured ${out} (${image.getSize().width}x${image.getSize().height})`)
        }).catch((e) => console.log(`capture failed: ${e.message}`))
      }, delay)
    }
    setTimeout(() => { openSettings() }, 6000)
    setTimeout(() => {
      if (settingsWin !== null && !settingsWin.isDestroyed()) {
        settingsWin.webContents.capturePage().then((image) => {
          const fs = require('node:fs')
          const out = path.join(captureDir, 'settings-capture.png')
          fs.writeFileSync(out, image.toPNG())
          console.log(`captured settings ${out}`)
        }).catch(() => {})
      }
    }, 9000)
  }

  // Strip the minimize/maximize/system-menu style bits. Even frameless and
  // toolbar windows keep them, and Windows 11 draws its light-blue window
  // control cluster on any window carrying them — the stray blue bar. The
  // clear-style.ps1 script (same dir) does the P/Invoke; spawn it after the
  // window exists.
  try {
    const { execFile } = require('node:child_process')
    const hwnd = win.getNativeWindowHandle().readInt32LE(0)
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(__dirname, 'clear-style.ps1'), '-Hwnd', String(hwnd)],
      { windowsHide: true })
  } catch (e) { /* best-effort */ }

  // Cursor tracking for the look-at interaction. Poll the global cursor once
  // per 100ms, compute its offset/angle relative to the window center, and
  // forward it to the renderer. Distance lets the renderer decide the
  // "near" threshold without coupling the renderer to screen geometry.
  const trackPointer = () => {
    if (win === null || win.isDestroyed()) return
    const cursor = screen.getCursorScreenPoint()
    const bounds = win.getBounds()
    const cx = bounds.x + bounds.width / 2
    const cy = bounds.y + bounds.height / 2
    const dx = cursor.x - cx
    const dy = cursor.y - cy
    const dist = Math.sqrt(dx * dx + dy * dy)
    const angle = Math.atan2(dy, dx)
    win.webContents.send('pet:pointer', { dx, dy, dist, angle })
  }
  pointerTimer = setInterval(trackPointer, 100)
  win.on('closed', () => {
    if (pointerTimer !== null) { clearInterval(pointerTimer); pointerTimer = null }
    win = null
  })

  ipcMain.on('pet:drag-move', (_e, delta) => {
    if (win === null) return
    const [wx, wy] = win.getPosition()
    win.setPosition(wx + Math.round(delta.dx), wy + Math.round(delta.dy))
  })
  ipcMain.on('pet:drag-end', () => {
    // Persist the window position when the user asked for it.
    if (win === null || !config.rememberPosition) return
    config.position = { x: win.getPosition()[0], y: win.getPosition()[1] }
    saveConfig(config)
  })
  ipcMain.on('pet:open-settings', () => openSettings())
  ipcMain.on('pet:show-context-menu', () => {
    // No coordinates at all: the right-click put the cursor on the pet, so
    // popup's default "current mouse position" is exactly right. Passing
    // renderer screenX/Y or even screen.getCursorScreenPoint() can be off by
    // the DPI scale factor and throw the menu far from the pet.
    popupPetMenu()
  })
  ipcMain.handle('pet:get-config', () => config)
  ipcMain.handle('pet:save-config', (_e, patch) => {
    const next = { ...config, ...patch, interactions: { ...config.interactions, ...(patch.interactions ?? {}) } }
    if (!saveConfig(next)) return { ok: false }
    config.size = next.size
    config.petId = next.petId
    config.name = next.name
    config.alwaysOnTop = next.alwaysOnTop
    config.rememberPosition = next.rememberPosition
    config.interactions = next.interactions
    applyConfig(next)
    return { ok: true }
  })
}

/** Apply a config change to the live window (sprite size / pet need a reload). */
function applyConfig(next) {
  if (win === null || win.isDestroyed()) return
  // Compare against what was actually applied last time, not the in-memory
  // config (which may already hold the new value when called from the file
  // watcher or the save-config IPC — that comparison would always be equal
  // and the size would never change).
  const sizeChanged = next.size !== appliedSize
  const petChanged = next.petId !== appliedPetId
  const scale = next.size / 208
  const spriteW = Math.round(192 * scale)
  const spriteH = Math.round(208 * scale)
  win.setAlwaysOnTop(next.alwaysOnTop, 'floating')
  if (sizeChanged || petChanged) {
    win.setSize(spriteW, spriteH + BUBBLE_BAND, false)
    process.env.PET_SPRITE_W = String(spriteW)
    process.env.PET_SPRITE_H = String(spriteH)
    process.env.PET_ID = next.petId
    process.env.PET_INTERACTIONS = JSON.stringify(next.interactions)
    appliedSize = next.size
    appliedPetId = next.petId
    win.webContents.reload()
  } else {
    win.webContents.send('pet:config', next)
  }
}

/* ---- settings window ---- */

/** Pop up the pet's native context menu at the current cursor position. */
function popupPetMenu() {
  // Right-click menu carries exactly one action: close the pet. Settings live
  // in the settings window (double-click) and the web settings panel — the
  // only places that control showing/hiding the pet. "隐藏" was dropped
  // because hiding and quitting both just make the pet vanish.
  const menu = Menu.buildFromTemplate([
    { label: '关闭宠物', click: () => closePet() },
  ])
  // No window, no coordinates: popup's default anchors at the cursor, which is
  // on the pet at right-click time. Explicit coords (renderer screenX/Y or
  // screen.getCursorScreenPoint) can be DPI-scaled and land far from the pet.
  menu.popup()
}

/**
 * Close the pet for good: persist enabled=false (so it stays closed across
 * DSH restarts), tell the host so the web "显示宠物" toggle flips off, then
 * quit. Reopening is the web settings panel's job alone.
 */
function closePet() {
  const next = { ...config, enabled: false }
  saveConfig(next)
  try {
    fetch(`${DSH_ORIGIN}/api/pet-codex/closed`, { method: 'POST' }).catch(() => {})
  } catch {
    // Best-effort: the host may be unreachable; the config file still says off.
  }
  app.quit()
}

function openSettings() {
  if (settingsWin !== null && !settingsWin.isDestroyed()) {
    settingsWin.focus()
    settingsWin.webContents.send('pet:config', config)
    return
  }
  const SETTINGS_W = 360
  const SETTINGS_H = 480
  // Open right above the pet window, centered on it (like a bubble expanded
  // upward), falling back to its right / left when it would overflow.
  const display = screen.getPrimaryDisplay().workArea
  let x = display.x + Math.round(display.width / 2 - SETTINGS_W / 2)
  let y = display.y + Math.round(display.height / 2 - SETTINGS_H / 2)
  if (win !== null && !win.isDestroyed()) {
    const [wx, wy] = win.getPosition()
    const [ww, wh] = win.getSize()
    const aboveX = Math.round(wx + ww / 2 - SETTINGS_W / 2)
    const aboveY = wy - SETTINGS_H - 8
    const rightX = wx + ww + 8
    const leftX = wx - SETTINGS_W - 8
    if (aboveY >= display.y && aboveX >= display.x && aboveX + SETTINGS_W <= display.x + display.width) {
      x = aboveX
      y = aboveY
    } else if (rightX + SETTINGS_W <= display.x + display.width) {
      x = rightX
      y = Math.max(display.y, Math.min(wy, display.y + display.height - SETTINGS_H))
    } else if (leftX >= display.x) {
      x = leftX
      y = Math.max(display.y, Math.min(wy, display.y + display.height - SETTINGS_H))
    }
  }
  settingsWin = new BrowserWindow({
    x,
    y,
    width: SETTINGS_W,
    height: SETTINGS_H,
    title: `桌面宠物设置 · ${config.name}`,
    backgroundColor: '#1c1c22',
    resizable: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  settingsWin.loadFile(path.join(__dirname, '..', 'settings', 'index.html'))
  settingsWin.on('closed', () => { settingsWin = null })
}

function openStream() {
  const url = `${DSH_ORIGIN}/api/pet-codex/stream`
  const relay = (frame) => {
    if (win !== null && !win.isDestroyed()) {
      win.webContents.send('pet:frame', frame)
    }
  }
  const connect = async () => {
    try {
      const res = await fetch(url, { headers: { accept: 'text/event-stream' } })
      if (!res.ok || res.body === null) throw new Error(`stream ${res.status}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const chunk = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue
            try {
              relay(JSON.parse(line.slice(6)))
            } catch {
              // Ignore malformed frames.
            }
          }
        }
      }
    } catch {
      // Stream dropped; retry shortly.
    }
    setTimeout(() => { connect() }, 3000)
  }
  connect()
}

/** Apply external config changes (web settings panel writes the file). */
function watchConfigFile() {
  try {
    fs.watch(CONFIG_PATH, { persistent: false }, () => {
      // Debounce: the web panel may write several fields in quick succession.
      clearTimeout(watchTimer)
      watchTimer = setTimeout(() => {
        const next = loadConfig()
        const changed = next.size !== config.size || next.petId !== config.petId
        config.size = next.size
        config.petId = next.petId
        config.name = next.name
        config.alwaysOnTop = next.alwaysOnTop
        config.rememberPosition = next.rememberPosition
        config.interactions = next.interactions
        if (changed) applyConfig(config)
      }, 250)
    })
  } catch {
    // Watching is best-effort; without it web edits apply on next launch.
  }
}

app.whenReady().then(() => {
  createWindow()
  watchConfigFile()
  openStream()
})
