/**
 * dsh-pet-codex desktop renderer — canvas-based spritesheet player. Draws the
 * v2 atlas frames onto a transparent canvas with drawImage.
 * Original atlas: 192x208 cells, 8 columns x 11 rows (rows 0-8 animations,
 * rows 9-10 the 16 clockwise look directions).
 *
 * Interaction model (all renderer-side, host only pushes session state):
 *   1. On load: wave once ("打招呼") with a greeting bubble, then idle.
 *   2. Cursor near the window: the pet looks at the cursor (rows 9-10).
 *   3. Click: one jumping burst, then back to the state animation.
 *   4. Drag: run toward the drag direction; release returns to idle/state.
 */

/** Atlas geometry (v2 contract). */
const FRAME_W = 192
const FRAME_H = 208
const COLS = 8
const ROWS = 11

/** Render scale from the main process (PET_SIZE / 208). */
const cfg = window.dshPet && window.dshPet.config ? window.dshPet.config : { spriteW: 177, spriteH: 200, petId: '', interactions: {} }
const SCALE = cfg.spriteH / FRAME_H
const DISPLAY_W = Math.round(FRAME_W * SCALE)
const DISPLAY_H = Math.round(FRAME_H * SCALE)
const PET_ID = cfg.petId || ''
const INTERACTIONS = cfg.interactions || {}

const DSH_ORIGIN = (window.dshPet && window.dshPet.dshOrigin) || 'http://127.0.0.1:3080'

const canvas = document.getElementById('stage')
const ctx = canvas.getContext('2d')
canvas.width = DISPLAY_W
canvas.height = DISPLAY_H

const bubbleEl = document.getElementById('bubble')
let bubbleTimer = 0

/**
 * Track table. `row` is the spritesheet row; `frames`/`durations` drive the
 * loop. One-shot tracks (`loop: false`) return to the host state animation
 * when they finish. `look` is special: it is a single static frame drawn from
 * rows 9-10 and never advances.
 */
const TRACKS = {
  idle: { row: 0, frames: [0, 1, 2, 3, 4, 5], durations: [400, 400, 500, 400, 400, 500], loop: true },
  'running-right': { row: 1, frames: [0, 1, 2, 3, 4, 5, 6, 7], durations: [225, 225, 225, 225, 225, 225, 225, 225], loop: true },
  'running-left': { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], durations: [225, 225, 225, 225, 225, 225, 225, 225], loop: true },
  waving: { row: 3, frames: [0, 1, 2, 3], durations: [350, 350, 350, 350], loop: false },
  jumping: { row: 4, frames: [0, 1, 2, 3, 4], durations: [300, 300, 300, 350, 350], loop: false },
  failed: { row: 5, frames: [0, 1, 2, 3, 4, 5, 6, 7], durations: [450, 450, 450, 500, 550, 600, 450, 450], loop: false },
  waiting: { row: 6, frames: [0, 1, 2, 3, 4, 5], durations: [450, 450, 500, 450, 450, 500], loop: true },
  running: { row: 7, frames: [0, 1, 2, 3, 4, 5], durations: [250, 250, 250, 250, 250, 250], loop: true },
  review: { row: 8, frames: [0, 1, 2, 3, 4, 5], durations: [550, 550, 550, 550, 550, 550], loop: true },
}

/** Per-track frame counts (rows 0-8), used to clamp the playback index. */
const FRAME_COUNTS = [6, 8, 8, 4, 5, 8, 6, 6, 6]

/**
 * Look directions: rows 9-10 hold 16 clockwise cells (000 = up). Map a
 * pointer angle (atan2 convention, screen coords) to {row, col}.
 */
function lookCellForAngle(angle, threshold) {
  // Normalize to [0, 360); 0° = screen right, 90° = down, 180° = left, 270° = up.
  let deg = ((angle * 180) / Math.PI + 90 + 360) % 360
  const step = Math.round(deg / 22.5) % 16
  const row = step < 8 ? 9 : 10
  const col = step < 8 ? step : step - 8
  return { row, col }
}

/** Current runtime state. */
let atlas = null
/** Host state animation from the SSE stream (what the pet "is doing"). */
let hostAnimation = 'idle'
let hostBubble = null
/** One-shot interaction animation ('waving' | 'jumping'), or null. */
let oneShot = null
/** Boot greeting window end (ms): wave keeps looping until this passes. */
let greetingUntil = 0
/** Current look cell ({row, col}) while the cursor is near, or null. */
let lookCell = null
/** Drag direction ('left' | 'right'), or null when not dragging. */
let dragDir = null
let index = 0
let elapsed = 0
let lastTs = 0
let raf = 0

function loadAtlas(petId) {
  // The host only spawns the window when a pet exists, but guard anyway: with
  // no pet id there is no atlas to load and retrying would only spam 400s.
  if (!petId) return
  const url = `${DSH_ORIGIN}/pet/codex/${encodeURIComponent(petId)}/spritesheet.webp?t=${Date.now()}`
  const img = new Image()
  img.onload = () => { atlas = img; paint() }
  img.onerror = () => { setTimeout(() => loadAtlas(petId), 3000) }
  img.src = url
}

/**
 * The track actually playing, by interaction priority:
 * drag > one-shot interaction > look > host state.
 */
function currentTrack() {
  if (dragDir !== null) return dragDir === 'left' ? 'running-left' : 'running-right'
  if (oneShot !== null) return oneShot
  if (lookCell !== null) return 'look'
  return hostAnimation
}

/** Draw the current frame region of the atlas onto the canvas. */
function paint() {
  // Full reset: reassigning canvas.width clears the entire backing store
  // (clearRect can leave residue under software rendering). Cheap at this
  // small size and guarantees no ghosting.
  canvas.width = DISPLAY_W
  canvas.height = DISPLAY_H
  if (atlas === null) return
  const trackName = currentTrack()
  if (trackName === 'look' && lookCell !== null) {
    // Static look frame from rows 9-10.
    ctx.drawImage(
      atlas,
      lookCell.col * FRAME_W, lookCell.row * FRAME_H, FRAME_W, FRAME_H,
      0, 0, DISPLAY_W, DISPLAY_H,
    )
    return
  }
  const def = TRACKS[trackName] ?? TRACKS.idle
  const row = def.row
  const col = def.frames[Math.min(index, def.frames.length - 1)] ?? 0
  ctx.drawImage(
    atlas,
    col * FRAME_W, row * FRAME_H, FRAME_W, FRAME_H,
    0, 0, DISPLAY_W, DISPLAY_H,
  )
}

/** rAF loop: advance the current track, then paint. */
function tick(ts) {
  const delta = lastTs === 0 ? 0 : ts - lastTs
  lastTs = ts
  const trackName = currentTrack()
  if (trackName !== 'look') {
    const def = TRACKS[trackName] ?? TRACKS.idle
    const n = Math.max(1, Math.min(FRAME_COUNTS[def.row] ?? def.frames.length, def.frames.length))
    elapsed += delta
    while (elapsed >= (def.durations[index] ?? 0) && index < n - 1) {
      elapsed -= def.durations[index] ?? 0
      index += 1
    }
    if (elapsed >= (def.durations[index] ?? 0)) {
      if (def.loop) { elapsed = 0; index = 0 } else { index = n - 1 }
    }
    // One-shot finished: clear it so the pet returns to the state animation.
    if (oneShot !== null && index >= n - 1 && elapsed >= (def.durations[index] ?? 0)) {
      const finished = oneShot
      if (finished === 'waving' && Date.now() < greetingUntil) {
        // The boot greeting keeps waving for its full window, then settles.
        index = 0
        elapsed = 0
      } else {
        oneShot = null
        index = 0
        elapsed = 0
        if (finished === 'waving') {
          // Greeting done: hide its bubble, then surface the host state copy
          // immediately instead of waiting for the next heartbeat frame.
          hideBubble()
          if (hostBubble !== null) showBubble(hostBubble)
        }
      }
    }
  }
  paint()
  raf = requestAnimationFrame(tick)
}

/* ---- status bubble ---- */

function showBubble(text) {
  bubbleEl.textContent = text
  bubbleEl.classList.add('show')
  clearTimeout(bubbleTimer)
  bubbleTimer = setTimeout(() => {
    bubbleEl.classList.remove('show')
  }, 6000)
}

function hideBubble() {
  clearTimeout(bubbleTimer)
  bubbleEl.classList.remove('show')
  bubbleEl.textContent = ''
}

/* ---- host state stream ---- */

function applyFrame(frame) {
  if (frame == null) return
  if (typeof frame.animation === 'string' && TRACKS[frame.animation] !== undefined) {
    hostAnimation = frame.animation
  }
  if (typeof frame.bubble === 'string' && frame.bubble.trim() !== '') {
    hostBubble = frame.bubble.trim()
    // Interaction animations keep their own copy; only show the state bubble
    // when no interaction is overriding the display.
    if (oneShot === null && lookCell === null && dragDir === null) showBubble(hostBubble)
  }
}

/* ---- cursor tracking (look interaction) ---- */

function applyPointer(p) {
  if (p == null) return
  const enabled = INTERACTIONS.look !== false
  // Near = within 320px of the window center, and not on top of the pet
  // itself (a click on the pet is a jump, not a look).
  const near = p.dist >= 24 && p.dist <= 320
  if (enabled && near && dragDir === null && oneShot === null) {
    const cell = lookCellForAngle(p.angle, 24)
    lookCell = cell
    // Keep the host bubble visible while looking.
    if (hostBubble !== null) showBubble(hostBubble)
  } else {
    lookCell = null
  }
}

/* ---- interactions: click (jump), drag (run) ---- */

let dragActive = false
let dragPointerId = null
let lastScreenX = 0
let lastScreenY = 0
let dragMoved = false
let clickTimer = 0

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  dragActive = true
  dragPointerId = e.pointerId
  lastScreenX = e.screenX
  lastScreenY = e.screenY
  dragMoved = false
  canvas.setPointerCapture(e.pointerId)
  e.preventDefault()
})

canvas.addEventListener('pointermove', (e) => {
  if (!dragActive || e.pointerId !== dragPointerId) return
  const dx = e.screenX - lastScreenX
  const dy = e.screenY - lastScreenY
  if (dx !== 0 || dy !== 0) {
    if (!dragMoved && Math.abs(dx) + Math.abs(dy) >= 4) {
      // Drag begins only after a small movement threshold, so a plain click
      // (which also fires pointerdown/up) stays a jump.
      dragMoved = true
      lastScreenX = e.screenX
      lastScreenY = e.screenY
      dragDir = dx < 0 ? 'left' : 'right'
      index = 0
      elapsed = 0
      oneShot = null
      lookCell = null
      return
    }
    lastScreenX = e.screenX
    lastScreenY = e.screenY
    if (dragDir !== null) {
      // Follow the horizontal movement: reverse direction when the cursor
      // crosses the starting point.
      dragDir = dx < 0 ? 'left' : 'right'
      window.dshPet.dragMove(dx, dy)
    }
  }
})

function endDrag(e) {
  if (!dragActive || e.pointerId !== dragPointerId) return
  dragActive = false
  dragPointerId = null
  try { canvas.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  if (dragMoved) {
    window.dshPet.dragEnd()
    dragDir = null
    index = 0
    elapsed = 0
    if (hostBubble !== null) showBubble(hostBubble)
  } else if (INTERACTIONS.click !== false) {
    // A click without drag: one jumping burst — but wait for a possible
    // double-click so a dblclick (which opens settings) does not also jump.
    clearTimeout(clickTimer)
    clickTimer = setTimeout(() => {
      oneShot = 'jumping'
      index = 0
      elapsed = 0
      lookCell = null
    }, 260)
  }
}
canvas.addEventListener('pointerup', endDrag)
canvas.addEventListener('pointercancel', endDrag)

/* ---- boot: wave once with a greeting bubble, then idle ---- */

loadAtlas(PET_ID)
raf = requestAnimationFrame(tick)
window.dshPet.onFrame((frame) => applyFrame(frame))
window.dshPet.onPointer((point) => applyPointer(point))
window.dshPet.onConfig((next) => {
  // Non-reload config updates (interaction toggles etc.) are applied live.
  if (next && typeof next === 'object' && next.interactions) {
    INTERACTIONS.look = next.interactions.look !== false
    INTERACTIONS.click = next.interactions.click !== false
  }
})

// Greeting: wave for ~3.2s with a greeting bubble, then idle/state. The host
// state stream stays muted until the greeting ends.
greetingUntil = Date.now() + 3200
oneShot = 'waving'
index = 0
elapsed = 0
showBubble('你好呀！')

/* ---- right-click: native context menu at the cursor (single path) ---- */

// The renderer's DOM contextmenu fires reliably on the transparent window
// (the same events that drive dragging) and gives exact screen coordinates.
// The main process must NOT also listen on webContents 'context-menu' — both
// firing would stack two popups on one right-click.
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  window.dshPet.showContextMenu()
})

// Double-click opens the settings window directly (in addition to the
// right-click menu and the tray icon).
canvas.addEventListener('dblclick', () => {
  clearTimeout(clickTimer)
  window.dshPet.openSettings()
})
