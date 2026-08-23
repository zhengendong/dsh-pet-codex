/**
 * dsh-pet-codex host half — owns the desktop pet lifecycle. Mounts the pet
 * service (session-event projection, SSE stream, multi-source pet roster),
 * spawns the Electron desktop window from a standalone config file, exposes
 * the minimal state/asset API, registers one clean `pet-codex` settings
 * namespace so the web settings panel can edit the same config the desktop
 * window uses, and serves the Codex → DSH pet sync endpoint.
 * @module dsh-pet-codex
 */

import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { installSettingsSection, settingsNamespace } from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { spawn, execSync, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PetService, makePetV2Routes, packageRoot, PET_API_PREFIX, type PetConfig } from './service.ts'
import { loadPetConfig, savePetConfig, type PetDesktopConfig } from './config.ts'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
// Value imports below keep the host/server type augmentations loaded.
import '@deepseek-ai/dsh-host-webserver'
import '@deepseek-ai/dsh-session'

/** Stable cordis plugin name (matches cordis.patch.yml insert id). */
export const name = 'pet-codex'

/** Services required before the pet can mount its surfaces. */
export const inject = ['webServer']

/** Settings namespace owned by this plugin (web settings panel ⇄ config file). */
export const PET_SETTINGS_NAMESPACE = 'pet-codex'

/** Settings schema mirrors the standalone desktop config. */
export const PET_SETTINGS_SCHEMA = z.object({
  enabled: z.boolean().default(true),
  size: z.number().step(1).min(120).max(250).default(200),
  petId: z.string().default(''),
  alwaysOnTop: z.boolean().default(true),
  rememberPosition: z.boolean().default(false),
})

/** The resolved settings-section shape (schema output type). */
export type PetSettingsSection = Schemastery.TypeT<typeof PET_SETTINGS_SCHEMA>

/** Map a settings section onto the standalone desktop config file. */
function sectionToConfig(section: PetSettingsSection, fallback: PetDesktopConfig): PetDesktopConfig {
  return {
    ...fallback,
    enabled: section.enabled ?? fallback.enabled,
    size: section.size ?? fallback.size,
    petId: section.petId ?? fallback.petId,
    alwaysOnTop: section.alwaysOnTop ?? fallback.alwaysOnTop,
    rememberPosition: section.rememberPosition ?? fallback.rememberPosition,
  }
}

/** Resolve the electron binary from this package's dependency tree. */
function resolveElectron(moduleBase: string): string | undefined {
  const require = createRequire(join(moduleBase, 'package.json'))
  try {
    const electronPath = require('electron')
    return typeof electronPath === 'string' && electronPath.length > 0 ? electronPath : undefined
  } catch {
    return undefined
  }
}

/** Apply the host half. */
export function apply(ctx: Context, config: PetConfig = {}): void {
  const home = resolveDshHome()
  const service = new PetService(ctx, packageRoot(), home)
  let electron: ChildProcess | undefined
  let electronBin: string | undefined
  /** Size/pet the live window was spawned with (restart when either changes). */
  let electronSize = 0
  let electronPetId = ''

  /** Resolve the desired pet id against the live roster (first available when missing). */
  const resolvePetId = (desired: string): string => {
    const roster = service.snapshot().pets
    if (desired !== '' && roster.some((p) => p.id === desired)) return desired
    return roster[0]?.id ?? ''
  }

  const spawnDesktop = (size: number, petId: string): void => {
    if (electronBin === undefined) electronBin = resolveElectron(import.meta.dirname)
    if (electronBin === undefined) {
      ctx.logger?.warn?.('dsh-pet-codex: electron not found — desktop pet disabled; install electron in this package')
      return
    }
    if (petId === '') {
      ctx.logger?.info?.('dsh-pet-codex: no pet available — desktop window stays closed')
      return
    }
    const desktopDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'desktop')
    if (!existsSync(desktopDir)) return
    // Kill any stale pet instances first: a previous DSH session (crash, kill)
    // can leave an orphan electron running our desktop dir; spawning a second
    // would stack two pets on screen.
    try {
      execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='electron.exe'\\" | Where-Object { \\$_.CommandLine -like \\"*${desktopDir}*\\" } | ForEach-Object { Stop-Process -Id \\$_.ProcessId -Force }"`, { stdio: 'ignore' })
    } catch {
      // Cleanup is best-effort; a failure must not block startup.
    }
    const proc = spawn(electronBin, [desktopDir], {
      env: {
        ...process.env,
        DSH_HOME: home,
        DSH_ORIGIN: `http://127.0.0.1:${config.port ?? 3080}`,
        PET_SIZE: String(size),
        PET_ID: petId,
      },
      stdio: 'ignore',
      detached: false,
      windowsHide: true,
    })
    electron = proc
    electronSize = size
    electronPetId = petId
    // Guard: only clear the reference if the exited process is the live one —
    // a restart swaps the reference before the old process finishes exiting.
    proc.on('exit', () => { if (electron === proc) electron = undefined })
  }

  const startDesktop = (size: number, petId: string): void => {
    if (electron !== undefined) return
    spawnDesktop(size, petId)
  }

  const stopDesktop = (): void => {
    if (electron === undefined) return
    electron.kill()
    electron = undefined
  }

  void service.init().then(async () => {
    // Session event stream → pet state machine.
    const off = ctx.on('session/event', (session: Session, event: SessionEvent) => {
      service.onSessionEvent(session, event)
    })
    ctx.effect(() => off, 'dsh-pet-codex: session event listener')

    // Pet API + SSE + asset routes.
    const routes = makePetV2Routes(service)
    ctx.effect(() => {
      const disposers = routes.map((route: WebRoute) => ctx.webServer.register(route))
      return () => { for (const dispose of disposers) dispose() }
    }, 'dsh-pet-codex: routes')

    // Hot-reload endpoint: restarts the desktop window so desktop-file fixes
    // apply without a DSH restart (the window reads its files at boot).
    const restartRoute: WebRoute = {
      kind: 'exact',
      path: `${PET_API_PREFIX}/restart`,
      handler: (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }
        stopDesktop()
        const cfg = sectionToConfig(current(), petConfig)
        if (cfg.enabled) startDesktop(cfg.size ?? 200, resolvePetId(cfg.petId ?? ''))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      },
    }
    ctx.effect(() => {
      const dispose = ctx.webServer.register(restartRoute)
      return () => { dispose() }
    }, 'dsh-pet-codex: restart route')

    // Sync endpoint: copies every valid Codex pet into the persistent DSH
    // user store, rescans the roster, re-broadcasts, and restarts the desktop
    // window so the running pet reloads its atlas. The web settings card calls
    // this from its "从 Codex 同步" button.
    const syncRoute: WebRoute = {
      kind: 'exact',
      path: `${PET_API_PREFIX}/sync-codex`,
      handler: (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }
        void service.syncFromCodex().then((result) => {
          // A successful sync rewrites the pet files on disk; restart the
          // desktop window so the running pet reloads its atlas instead of
          // keeping the image it loaded at boot.
          if (result.copied.length > 0) {
            const cfg = sectionToConfig(current(), petConfig)
            if (cfg.enabled) {
              stopDesktop()
              startDesktop(cfg.size ?? 200, resolvePetId(cfg.petId ?? ''))
            }
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ...result }))
        }, (e) => {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }))
        })
      },
    }
    ctx.effect(() => {
      const dispose = ctx.webServer.register(syncRoute)
      return () => { dispose() }
    }, 'dsh-pet-codex: sync route')

    // Keep the status bubble fresh during long-running activity.
    service.startHeartbeat()
    ctx.effect(() => () => { service.stopHeartbeat() }, 'dsh-pet-codex: heartbeat teardown')

    // Settings surface: the `pet-codex` namespace mirrors the standalone config
    // file. Web edits land in the file; the desktop window watches it and
    // applies changes live (no restart, no flicker). The window lifecycle is
    // driven only by the `enabled` flag, persisted in the config file so a
    // closed pet stays closed across DSH restarts.
    const petConfig = await loadPetConfig(home)
    const section = sectionToConfig(petConfig, petConfig)
    // Normalize the stored pet id against the live roster so a stale id (e.g.
    // left behind by another plugin) never leaves the picker pointing at a pet
    // that does not exist; the first available pet wins when it is empty.
    const resolvedPetId = resolvePetId(section.petId)
    if (resolvedPetId !== section.petId) {
      section.petId = resolvedPetId
      void savePetConfig(sectionToConfig(section, petConfig), home)
    }
    let current: () => PetSettingsSection = () => section
    installSettingsSection(ctx, settingsNamespace(PET_SETTINGS_NAMESPACE), PET_SETTINGS_SCHEMA, section, {
      setSource: (source) => { current = source },
      onChange: () => {
        const next = sectionToConfig(current(), petConfig)
        void savePetConfig(next, home)
        if (!next.enabled) {
          stopDesktop()
          return
        }
        // The window watches the config file for size/pet changes and applies
        // them live; only spawn it once if it is not running.
        startDesktop(next.size ?? 200, resolvePetId(next.petId ?? ''))
      },
    })

    // Desktop-closed endpoint: the Electron window calls this before quitting
    // so the web "显示宠物" toggle reflects reality (enabled=false) and the
    // closed state persists across DSH restarts.
    const closedRoute: WebRoute = {
      kind: 'exact',
      path: `${PET_API_PREFIX}/closed`,
      handler: (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }
        const next = sectionToConfig(current(), petConfig)
        next.enabled = false
        void savePetConfig(next, home)
        const settings = ctx.get('settings') as { replace: (ns: unknown, section: object) => Promise<void> } | undefined
        if (settings !== undefined) {
          void settings.replace(settingsNamespace(PET_SETTINGS_NAMESPACE), { enabled: false }).catch(() => {})
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      },
    }
    ctx.effect(() => {
      const dispose = ctx.webServer.register(closedRoute)
      return () => { dispose() }
    }, 'dsh-pet-codex: closed route')
  })

  // Ensure the desktop pet stops with the plugin fiber.
  ctx.effect(() => () => { stopDesktop() }, 'dsh-pet-codex: desktop teardown')
}
