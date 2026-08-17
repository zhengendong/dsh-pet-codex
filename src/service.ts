/**
 * Pet host service — owns the pet roster across every source (built-in
 * package assets, the persistent DSH user store, the Codex CLI store), the
 * session-activity state machine, the SSE stream the desktop window consumes,
 * and the Codex → DSH sync that copies a user's Codex pets into the persistent
 * DSH user store. No affinity, no persistence: the desktop window manages its
 * own configuration file.
 * @module dsh-pet-codex/service
 */

import type { Context } from '@deepseek-ai/cordis'
import { readdir, readFile, cp, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { PetStateMachine, type PetStateSnapshot } from './state.ts'
import { projectOfficialEvent, emptyProjectionRuntime, type ProjectionRuntime } from './event-projection.ts'

/** Browser-facing base path of the pet API. */
export const PET_API_PREFIX = '/api/pet-codex'

/** Browser-facing base path of per-pet asset routes: /pet/codex/<petId>/<file>. */
export const PET_ASSET_PREFIX = '/pet/codex'

/** One built-in pet's manifest (mirrors assets/pets/<id>/pet.json). */
export interface PetManifest {
  /** Stable pet id (directory name). */
  id: string
  /** User-facing display name. */
  displayName: string
  /** One short sentence. */
  description?: string
  /** Atlas contract version; 2 is the full 8×11 layout. */
  spriteVersionNumber?: number
  /** Atlas file name inside the pet directory (default spritesheet.webp). */
  spritesheetPath?: string
  /** Optional explicit per-row frame counts (rows 0–8). */
  frames?: number[]
}

/** Where a pet was discovered. */
export type PetSource = 'builtin' | 'dsh' | 'codex'

/** One loaded pet: manifest plus resolved asset paths. */
export interface Pet {
  manifest: PetManifest
  /** Absolute pet directory (package assets, the DSH user store, or the Codex store). */
  dir: string
  /** Absolute spritesheet path. */
  spritesheetPath: string
  /** Per-row frame counts for rows 0–8 (manifest override or contract default). */
  frameCounts: number[]
  /** Where the pet was discovered. */
  source: PetSource
}

/** One compact stream frame the SSE endpoint pushes to the desktop window. */
export interface PetStreamFrame {
  /** Animation track currently playing (spritesheet row name). */
  animation: string
  /** Human-readable status line (tool name / phase), when any. */
  bubble?: string
  /** Wall-clock ms the animation started. */
  at: number
  /** Raw activity phase. */
  phase: string
  /** Whether any session is active. */
  sessionActive: boolean
  /** Active pet id (for the desktop client to pick its spritesheet). */
  petId: string
}

/** Atlas geometry per the v2 contract. */
export const FRAME_WIDTH = 192
export const FRAME_HEIGHT = 208
export const FRAME_COLUMNS = 8
export const STANDARD_ROWS = 9
/** Per-track frame counts for a v2 atlas (rows 0–8). */
export const STANDARD_FRAME_COUNTS: readonly number[] = [6, 8, 8, 4, 5, 8, 6, 6, 6]

export interface PetConfig {
  /** DSH web server port (for the desktop pet's DSH_ORIGIN). */
  port?: number
}

/** Absolute path of this package's built-in pet store. */
export function petStoreRoot(pkgRoot: string): string {
  return join(pkgRoot, 'assets', 'pets')
}

/** Absolute path of the persistent user pet store under a DSH home. */
export function userDshPetsRoot(home: string): string {
  return join(home, 'dsh-pet', 'pets')
}

/** Absolute path of the Codex CLI pet store (~/.codex/pets). */
export function userCodexPetsRoot(): string {
  return join(homedir(), '.codex', 'pets')
}

/** Load one pet directory. Undefined when it lacks a valid manifest or atlas. */
async function loadPet(dir: string, source: PetSource): Promise<Pet | undefined> {
  const manifestPath = join(dir, 'pet.json')
  if (!existsSync(manifestPath)) return undefined
  let raw: string
  try {
    raw = await readFile(manifestPath, 'utf8')
  } catch {
    return undefined
  }
  let manifest: PetManifest
  try {
    manifest = JSON.parse(raw) as PetManifest
  } catch {
    return undefined
  }
  if (manifest === null || typeof manifest !== 'object' || typeof manifest.id !== 'string') return undefined
  const sheet = manifest.spritesheetPath ?? 'spritesheet.webp'
  const spritesheetPath = join(dir, sheet)
  if (!existsSync(spritesheetPath)) return undefined
  const frameCounts = Array.isArray(manifest.frames) && manifest.frames.length === STANDARD_ROWS
    ? manifest.frames.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(FRAME_COLUMNS, Math.trunc(n))) : FRAME_COLUMNS))
    : [...STANDARD_FRAME_COUNTS]
  return { manifest, dir, spritesheetPath, frameCounts, source }
}

/**
 * PetService — one per host context. Owns the built-in pet roster and the
 * session-activity state machine. Deliberately stateless across restarts:
 * the desktop window persists its own choices.
 */
export class PetService {
  private pets = new Map<string, Pet>()
  private active: Pet | null = null
  private readonly machine: PetStateMachine
  private readonly runtimes = new Map<string, ProjectionRuntime>()
  /** SSE stream subscribers: each receives one compact state frame on change. */
  private readonly subscribers = new Set<(frame: PetStreamFrame) => void>()
  /** Periodic re-broadcast while an active status is showing (see startHeartbeat). */
  private heartbeat: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly ctx: Context,
    private readonly pkgRoot: string,
    private readonly home: string,
  ) {
    this.machine = new PetStateMachine()
  }

  /** Load the pet roster from every source (builtin → DSH user store → Codex). Call once at boot. */
  async init(): Promise<void> {
    this.pets = await scanAllPets(this.pkgRoot, this.home)
    this.active = this.pets.values().next().value as Pet | undefined ?? null
  }

  /**
   * Copy every valid pet from the Codex CLI store into the persistent DSH
   * user store, then rescan and re-broadcast so the roster updates live.
   * Returns the copied pet ids and the skipped directory names.
   */
  async syncFromCodex(): Promise<{ copied: string[]; skipped: string[] }> {
    const srcRoot = userCodexPetsRoot()
    const dstRoot = userDshPetsRoot(this.home)
    const copied: string[] = []
    const skipped: string[] = []
    let entries: string[] = []
    try {
      entries = await readdir(srcRoot, { withFileTypes: true })
        .then((list) => list.filter((e) => e.isDirectory()).map((e) => e.name))
    } catch {
      // No Codex pet store: nothing to sync.
      return { copied, skipped }
    }
    await mkdir(dstRoot, { recursive: true })
    for (const name of entries.sort()) {
      const src = join(srcRoot, name)
      const srcPet = await loadPet(src, 'codex')
      if (srcPet === undefined) {
        skipped.push(name)
        continue
      }
      await cp(src, join(dstRoot, name), { recursive: true, force: true })
      copied.push(srcPet.manifest.id)
    }
    this.pets = await scanAllPets(this.pkgRoot, this.home)
    if (this.active === null || !this.pets.has(this.active.manifest.id)) {
      this.active = this.pets.values().next().value as Pet | undefined ?? null
    }
    this.broadcast()
    return { copied, skipped }
  }

  /** Handle one official session event. */
  onSessionEvent(session: Session, event: SessionEvent): void {
    const sessionId = String(session.id)
    let runtime = this.runtimes.get(sessionId)
    if (runtime === undefined) {
      runtime = emptyProjectionRuntime()
      this.runtimes.set(sessionId, runtime)
    }
    const transition = projectOfficialEvent(event, runtime)
    if (transition === undefined) return
    this.machine.onActivityStatus(transition.input)
    this.broadcast()
  }

  /** Derive the current compact stream frame. */
  currentFrame(): PetStreamFrame {
    const snap = this.machine.render()
    return {
      animation: snap.animation,
      ...(snap.bubble === undefined ? {} : { bubble: snap.bubble }),
      at: snap.animationStartedAt,
      phase: snap.rawPhase,
      sessionActive: snap.sessionActive,
      petId: this.active?.manifest.id ?? '',
    }
  }

  /** Subscribe to state-change frames. Returns an unsubscribe function. */
  subscribe(listener: (frame: PetStreamFrame) => void): () => void {
    this.subscribers.add(listener)
    // Push the current frame immediately so a new consumer renders instantly.
    listener(this.currentFrame())
    return () => { this.subscribers.delete(listener) }
  }

  /** Broadcast the current frame to every subscriber. */
  private broadcast(): void {
    if (this.subscribers.size === 0) return
    const frame = this.currentFrame()
    for (const listener of this.subscribers) listener(frame)
  }

  /**
   * Re-push the current frame while the pet shows an active status. The SSE
   * stream only emits on state change, so a long tool call would otherwise
   * leave the desktop bubble stale after its fade timer. Re-broadcasting the
   * same frame every few seconds keeps the bubble fresh without restarting
   * the animation (the renderer ignores identical animations).
   */
  startHeartbeat(): void {
    if (this.heartbeat !== null) return
    this.heartbeat = setInterval(() => {
      const snap = this.machine.render()
      if (snap.rawPhase !== 'idle' && snap.bubble !== undefined) this.broadcast()
    }, 4000)
  }

  /** Stop the heartbeat. */
  stopHeartbeat(): void {
    if (this.heartbeat === null) return
    clearInterval(this.heartbeat)
    this.heartbeat = null
  }

  /** The current state snapshot (for the state API). */
  snapshot(): { pet: PetManifest | null; pets: Array<{ id: string; displayName: string; source: PetSource }>; animation: PetStateSnapshot } {
    return {
      pet: this.active === null ? null : this.active.manifest,
      pets: [...this.pets.values()]
        .sort((a, b) => a.manifest.displayName.localeCompare(b.manifest.displayName, 'zh'))
        .map((p) => ({ id: p.manifest.id, displayName: p.manifest.displayName, source: p.source })),
      animation: this.machine.render(),
    }
  }

  /** Read one asset file of a built-in pet. Returns undefined when missing. */
  async asset(petId: string, file: string): Promise<Buffer | undefined> {
    const pet = this.pets.get(decodeURIComponent(petId))
    if (pet === undefined) return undefined
    const safe = file.replace(/^[/\\]+/, '').replace(/\.\./g, '')
    try {
      return await readFile(join(pet.dir, safe))
    } catch {
      return undefined
    }
  }
}

/** Scan one pet store directory for every loadable pet, keyed by pet id. */
async function scanDir(root: string, source: PetSource): Promise<Map<string, Pet>> {
  const pets = new Map<string, Pet>()
  let entries: string[] = []
  try {
    entries = await readdir(root, { withFileTypes: true })
      .then((list) => list.filter((e) => e.isDirectory()).map((e) => e.name))
  } catch {
    return pets
  }
  for (const name of entries.sort()) {
    const pet = await loadPet(join(root, name), source)
    if (pet !== undefined) pets.set(pet.manifest.id, pet)
  }
  return pets
}

/**
 * Scan every pet source into one roster: built-in package assets, the
 * persistent DSH user store, then the Codex CLI store. Later sources overwrite
 * earlier ones for the same pet id (Codex wins over DSH wins over builtin), so
 * a synced Codex pet shadows a same-id builtin pet.
 */
export async function scanAllPets(pkgRoot: string, home: string): Promise<Map<string, Pet>> {
  const pets = new Map<string, Pet>()
  const sources: ReadonlyArray<readonly [string, PetSource]> = [
    [petStoreRoot(pkgRoot), 'builtin'],
    [userDshPetsRoot(home), 'dsh'],
    [userCodexPetsRoot(), 'codex'],
  ]
  for (const [root, source] of sources) {
    const found = await scanDir(root, source)
    for (const [id, pet] of found) pets.set(id, pet)
  }
  return pets
}

/** Resolve this package's root from the built module path (lib/ → package root). */
export function packageRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..')
}

/** Build the full route family for one service. */
export function makePetV2Routes(service: PetService): WebRoute[] {
  type Res = { writeHead: (code: number, headers: Record<string, string>) => void; end: (body: string) => void }
  const json = (res: Res, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }

  const get = (path: string, run: () => Promise<unknown> | unknown): WebRoute => ({
    kind: 'exact',
    path,
    handler: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405)
        res.end()
        return
      }
      Promise.resolve(run()).then((v) => json(res, 200, v), (e) => json(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) }))
    },
  })

  return [
    get(`${PET_API_PREFIX}/state`, () => service.snapshot()),
    {
      // Real-time state stream for the desktop window: each state change
      // pushes one compact JSON frame over SSE. The connection stays open
      // with periodic heartbeat comments so proxies and the desktop client
      // can detect liveness; a closed connection unsubscribes.
      kind: 'exact',
      path: `${PET_API_PREFIX}/stream`,
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
        })
        if (req.method === 'HEAD') {
          res.end()
          return
        }
        const write = (frame: unknown): void => {
          res.write(`data: ${JSON.stringify(frame)}\n\n`)
        }
        res.write(': connected\n\n')
        const unsubscribe = service.subscribe((frame) => write(frame))
        const heartbeat = setInterval(() => { res.write(': ping\n\n') }, 15_000)
        res.on('close', () => {
          clearInterval(heartbeat)
          unsubscribe()
        })
        res.on('error', () => {
          clearInterval(heartbeat)
          unsubscribe()
        })
      },
    },
    {
      kind: 'prefix',
      // No trailing slash: the matcher tests pathname.startsWith(`${prefix}/`),
      // so a trailing slash would require the request to begin with /pet/codex//.
      path: PET_ASSET_PREFIX,
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        const url = new URL(req.url ?? '/', 'http://localhost')
        const rest = decodeURIComponent(url.pathname.slice(PET_ASSET_PREFIX.length + 1))
        const [petId, ...fileParts] = rest.split('/')
        if (petId === undefined || fileParts.length === 0) {
          res.writeHead(400)
          res.end('dsh-pet-codex: expected /pet/codex/<petId>/<file>')
          return
        }
        const fileName = fileParts.join('/')
        void service.asset(petId, fileName).then((body) => {
          if (body === undefined) {
            res.writeHead(404)
            res.end('not found')
            return
          }
          const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
          const mime = ext === '.webp' ? 'image/webp' : ext === '.json' ? 'application/json; charset=utf-8' : 'application/octet-stream'
          res.writeHead(200, {
            'content-type': mime,
            'content-length': String(body.byteLength),
            'cache-control': 'no-cache',
          })
          if (req.method === 'HEAD') {
            res.end()
            return
          }
          res.end(body)
        })
      },
    },
  ]
}
