/**
 * Pet desktop configuration — a standalone file owned by the desktop pet, not
 * part of the DSH web settings surface. The desktop window reads/writes it
 * through IPC; the host reads the launch-relevant subset when spawning the
 * window.
 * @module dsh-pet-codex/config
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Default desktop pet config. */
export interface PetDesktopConfig {
  /** Whether the desktop window should run. */
  enabled: boolean
  /** Sprite size in px (pet height). */
  size: number
  /** Active pet id from the built-in roster. */
  petId: string
  /** Pet display name (bubble/context copy). */
  name: string
  /** Window always on top. */
  alwaysOnTop: boolean
  /** Window opacity 0.1–1. */
  opacity: number
  /** Remember the window position across restarts. */
  rememberPosition: boolean
  /** Last window position, when rememberPosition. */
  position?: { x: number; y: number }
  /** Mouse interaction toggles. */
  interactions: {
    /** Look at the cursor when it is near. */
    look: boolean
    /** Wave when the cursor hovers. */
    wave: boolean
    /** Jump on click. */
    click: boolean
  }
}

export const PET_CONFIG_FILE_NAME = 'config.json'
export const PET_CONFIG_DIR_NAME = 'dsh-pet'

/** Absolute path of the desktop pet config file. */
export function petConfigFile(home: string = resolveDshHome()): string {
  return join(home, PET_CONFIG_DIR_NAME, PET_CONFIG_FILE_NAME)
}

export function defaultPetConfig(): PetDesktopConfig {
  return {
    enabled: true,
    size: 200,
    petId: '',
    name: '桌面宠物',
    alwaysOnTop: true,
    opacity: 1,
    rememberPosition: false,
    interactions: { look: true, wave: true, click: true },
  }
}

/** Load the desktop config; missing/corrupt files fall back to defaults. */
export async function loadPetConfig(home: string = resolveDshHome()): Promise<PetDesktopConfig> {
  const path = petConfigFile(home)
  const fallback = defaultPetConfig()
  if (!existsSync(path)) return fallback
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return fallback
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return fallback
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
  const src = parsed as Record<string, unknown>
  const interactions = {
    ...fallback.interactions,
    ...(typeof src.interactions === 'object' && src.interactions !== null ? src.interactions as Partial<PetDesktopConfig['interactions']> : {}),
  }
  const config: PetDesktopConfig = {
    ...fallback,
    ...src as Partial<PetDesktopConfig>,
    interactions,
    size: clampNumber(src.size, 120, 250, fallback.size),
    opacity: clampNumber(src.opacity, 0.1, 1, fallback.opacity),
    enabled: typeof src.enabled === 'boolean' ? src.enabled : fallback.enabled,
    alwaysOnTop: typeof src.alwaysOnTop === 'boolean' ? src.alwaysOnTop : fallback.alwaysOnTop,
    rememberPosition: typeof src.rememberPosition === 'boolean' ? src.rememberPosition : fallback.rememberPosition,
  }
  if (typeof src.petId === 'string' && src.petId.length > 0) config.petId = src.petId
  if (typeof src.name === 'string' && src.name.trim().length > 0) config.name = src.name.trim().slice(0, 20)
  if (typeof src.position === 'object' && src.position !== null) {
    const pos = src.position as Record<string, unknown>
    if (typeof pos.x === 'number' && typeof pos.y === 'number') config.position = { x: pos.x, y: pos.y }
  }
  return config
}

/** Save the desktop config (best-effort, atomic-ish write). */
export async function savePetConfig(config: PetDesktopConfig, home: string = resolveDshHome()): Promise<void> {
  const path = petConfigFile(home)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(config, undefined, 2) + '\n', 'utf8')
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, n))
}
