/**
 * dsh-pet-codex browser half — registers one settings card into the official
 * `settings.plugin.item` slot (the DSH plugin-config section, the same
 * mechanism the shipped bash/agent-loop/visual cards use). The card edits the
 * `pet-codex` settings namespace, whose host side mirrors it onto the
 * standalone desktop config file and controls the desktop window lifecycle,
 * and offers a "从 Codex 同步" button that copies the user's Codex pets into
 * the DSH user store. Styling mirrors the official plugin card chrome
 * (--dsw-alias-* tokens, 12px radius, separated fields) so it reads as a
 * native section entry.
 * @module dsh-pet-codex/client
 */

import type { ClientContext, SettingsScope, SnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { createElement, useState } from 'react'

// The `settings.plugin.item` slot is declared by the plugin-configuration
// section package (ui-settings-plugins), which ships compiled inside the web
// app rather than as a resolvable node module. Declare the same shape here so
// this plugin can register a card into it without depending on that package.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'settings.plugin.item': { kind: 'list'; scope: 'root'; owner: { children?: never } }
  }
}

/** Settings namespace the pet card edits (the Host plugin registers it). */
const PET_SETTINGS_NS = 'pet-codex'

/** Size slider bounds (the pet gets unwieldy above 250px). */
const SIZE_MIN = 120
const SIZE_MAX = 250

/** Required services. */
export const inject = ['slots', 'settingsScope']

/** Locale copy shared by the settings card. */
const ZH: Record<string, string> = {
  'pet.title': '桌面宠物',
  'pet.description': '在桌面上显示一个悬浮宠物，随 DSH 的工作状态做出反应',
  'pet.enabled': '显示宠物',
  'pet.size': '尺寸',
  'pet.sizeHint': '120–250，拖滑块调整',
  'pet.petId': '宠物',
  'pet.petIdHint': '选择喜欢的宠物',
  'pet.alwaysOnTop': '置顶显示',
  'pet.alwaysOnTopHint': '始终浮在其他窗口之上',
  'pet.rememberPosition': '记住位置',
  'pet.rememberPositionHint': '拖动后下次启动停在原处',
  'pet.sync': '从 Codex 同步',
  'pet.syncing': '同步中…',
  'pet.syncHint': '把 ~/.codex/pets 下的宠物复制到 DSH 用户目录（持久化）',
  'pet.syncDone': '已同步 {n} 个宠物',
  'pet.syncNone': '未发现可同步的 Codex 宠物',
  'pet.syncError': '同步失败，请检查 ~/.codex/pets',
}
const t = (key: string): string => ZH[key] ?? key

/**
 * Live form over one settings namespace: every control writes its field
 * immediately (no save button) — the host mirrors the value onto the desktop
 * config file and the window applies it live.
 */
class PetForm {
  private listeners = new Set<() => void>()

  constructor(private readonly scope: SettingsScope<Record<string, unknown>>) {
    scope.subscribe(() => this.publish())
  }

  bind<T>(project: () => T): SnapshotStore<T> {
    const store = createSnapshotStore(project())
    this.listeners.add(() => { store.set(project()) })
    return store
  }

  shell(): { available: boolean; writable: boolean } {
    const snap = this.scope.getSnapshot()
    return { available: snap.status !== 'loading', writable: snap.writable }
  }

  field(field: string): { text: string } {
    const stored = (this.scope.getSnapshot().value as Record<string, unknown> | undefined)?.[field]
    return { text: stored === undefined ? '' : String(stored) }
  }

  actions() {
    return {
      /** Write one field immediately through the settings scope. */
      set: (field: string, text: string) => { void this.scope.set(field, coerce(field, text)) },
    }
  }

  /** Re-publish the current snapshot (e.g. after the pet roster changed). */
  refresh(): void { this.publish() }

  private publish(): void {
    for (const listener of this.listeners) listener()
  }
}

/** Coerce a draft string to the field's stored type. */
function coerce(field: string, text: string): unknown {
  const trimmed = text.trim()
  if (field === 'enabled' || field === 'alwaysOnTop' || field === 'rememberPosition') return trimmed === 'true'
  if (field === 'size') {
    const n = Number(trimmed)
    return Number.isFinite(n) ? Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(n))) : SIZE_MIN
  }
  return trimmed
}

/* ---- styling (mirrors the official plugin card chrome) ---- */

const css = {
  card: {
    listStyle: 'none' as const,
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 12,
    background: 'var(--dsw-alias-bg-layer-3)',
    transition: 'border-color .16s, background .16s',
  },
  cardOpen: { background: 'var(--dsw-alias-bg-layer-2)', borderColor: 'var(--dsw-alias-label-dimmed)' },
  header: {
    width: '100%',
    appearance: 'none',
    border: 0,
    background: 'none',
    font: 'inherit',
    color: 'inherit',
    textAlign: 'left' as const,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '14px 16px',
    borderRadius: 12,
  },
  headText: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' as const, gap: 4 },
  name: { fontSize: 15, fontWeight: 600, lineHeight: 1.4, color: 'var(--dsw-alias-label-primary)' },
  description: { fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' },
  chevron: { flex: 'none', color: 'var(--dsw-alias-label-tertiary)', transition: 'transform .16s', display: 'inline-flex' },
  chevronOpen: { transform: 'rotate(180deg)' },
  body: { borderTop: '1px solid var(--dsw-alias-border-l2)', margin: '0 16px', paddingBottom: 8 },
  field: { display: 'flex', flexDirection: 'column' as const, gap: 6, padding: '12px 0' },
  fieldBorder: { borderTop: '1px solid var(--dsw-alias-border-l2)' },
  label: { fontSize: 13, fontWeight: 500, lineHeight: 1.5, color: 'var(--dsw-alias-label-primary)' },
  hint: { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' },
  value: { fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
  input: {
    height: 34,
    padding: '0 12px',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 8,
    background: 'var(--dsw-alias-bg-layer-3)',
    font: 'inherit',
    fontSize: 13,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)',
  },
  // Dropdown: same shell as input but with the browser chrome reset and a
  // custom caret so the chevron matches the rest of the chrome instead of
  // showing the OS-native arrow.
  select: {
    appearance: 'none',
    WebkitAppearance: 'none',
    MozAppearance: 'none',
    height: 34,
    padding: '0 32px 0 12px',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 8,
    background: 'var(--dsw-alias-bg-layer-3)',
    backgroundImage: 'url("data:image/svg+xml;charset=UTF-8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2710%27 height=%276%27 viewBox=%270 0 10 6%27%3E%3Cpath fill=%27none%27 stroke=%27%23a0a0ad%27 stroke-width=%271.5%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27 d=%27M1 1l4 4 4-4%27/%3E%3C/svg%3E")',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'right 10px center',
    backgroundSize: '10px 6px',
    font: 'inherit',
    fontSize: 13,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)',
    cursor: 'pointer',
  },
  range: { width: '100%', accentColor: 'var(--dsw-alias-brand-primary)' },
  checkbox: { width: 16, height: 16, accentColor: 'var(--dsw-alias-brand-primary)', flex: 'none' },
  button: {
    alignSelf: 'flex-start',
    height: 34,
    padding: '0 14px',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 8,
    background: 'var(--dsw-alias-bg-layer-3)',
    font: 'inherit',
    fontSize: 13,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)',
    cursor: 'pointer',
  },
}

/** One field block: label + control on a row, hint below. `first` omits the divider. */
function fieldStyle(first?: boolean) {
  return { ...css.field, ...(first ? {} : css.fieldBorder) }
}

function BooleanField({ label, hint, value, onEdit, first }: { label: string; hint?: string; value: boolean; onEdit: (v: boolean) => void; first?: boolean }) {
  return createElement('div', { style: fieldStyle(first) },
    createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      createElement('span', { style: css.label }, label),
      createElement('input', {
        type: 'checkbox',
        checked: value,
        onChange: (e: { target: { checked: boolean } }) => onEdit(e.target.checked),
        style: css.checkbox,
      }),
    ),
    hint ? createElement('p', { style: css.hint }, hint) : null,
  )
}

function SizeField({ label, hint, value, onEdit, first }: { label: string; hint: string; value: number; onEdit: (v: number) => void; first?: boolean }) {
  // Label and current value on their own row (space-between so the label is
  // never squeezed), slider on its own full-width row below.
  return createElement('div', { style: fieldStyle(first) },
    createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      createElement('span', { style: css.label }, label),
      createElement('span', { style: css.value }, `${value}px`),
    ),
    createElement('input', {
      type: 'range',
      min: SIZE_MIN,
      max: SIZE_MAX,
      step: 1,
      value,
      onChange: (e: { target: { value: string } }) => onEdit(Number(e.target.value)),
      style: { ...css.range, marginTop: 2 },
    }),
    createElement('p', { style: { ...css.hint, marginTop: 4 } }, hint),
  )
}

function PetField({ label, hint, value, pets, onEdit, first }: { label: string; hint: string; value: string; pets: Array<{ id: string; displayName: string; source?: string }>; onEdit: (v: string) => void; first?: boolean }) {
  // Label on its own row, select full-width below — same stack as the slider.
  const suffix = (source: string | undefined): string => (source === 'codex' ? ' · Codex' : source === 'dsh' ? ' · DSH' : '')
  return createElement('div', { style: fieldStyle(first) },
    createElement('span', { style: css.label }, label),
    createElement('select', {
      style: { ...css.select, width: '100%', marginTop: 4 },
      value,
      onChange: (e: { target: { value: string } }) => onEdit(e.target.value),
    }, pets.length > 0
      ? pets.map((p) => createElement('option', { key: p.id, value: p.id }, p.displayName + suffix(p.source)))
      : createElement('option', { value }, value || '未选择宠物')),
    createElement('p', { style: { ...css.hint, marginTop: 4 } }, hint),
  )
}

/** One button row: the Codex → DSH sync action and its hint below. */
function SyncField({ hint, busy, onSync, first }: { hint: string; busy: boolean; onSync: () => void; first?: boolean }) {
  return createElement('div', { style: fieldStyle(first) },
    createElement('button', {
      type: 'button',
      disabled: busy,
      onClick: onSync,
      style: { ...css.button, opacity: busy ? 0.6 : 1 },
    }, busy ? t('pet.syncing') : t('pet.sync')),
    createElement('p', { style: { ...css.hint, marginTop: 4 } }, hint),
  )
}

/** Outlined chevron matching the official IconChevronDownOutline14 (stroke style). */
function Chevron({ open }: { open: boolean }) {
  return createElement('span', { style: { ...css.chevron, ...(open ? css.chevronOpen : {}) } },
    createElement('svg', {
      width: 14,
      height: 14,
      viewBox: '0 0 14 14',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
      createElement('path', { d: 'M3.5 5.25 7 8.75l3.5-3.5' }),
    ),
  )
}

/** The pet settings card component — every control writes live (no save). */
export function PetSettingsCard(props: {
  state: { available: boolean; writable: boolean; fields: Record<string, { text: string }> }
  pets: Array<{ id: string; displayName: string; source?: string }>
  set: (field: string, text: string) => void
  onSync: () => Promise<{ copied: string[]; skipped: string[] } | null>
}) {
  const { state, pets, set, onSync } = props
  const [open, setOpen] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')
  if (!state.available) return null
  const setBool = (field: string) => (v: boolean) => set(field, String(v))
  const f = (key: string) => state.fields[key]?.text ?? ''
  const b = (key: string) => f(key) === 'true'
  const n = (key: string) => { const v = Number(f(key)); return Number.isFinite(v) ? v : SIZE_MIN }
  const runSync = (): void => {
    setSyncBusy(true)
    setSyncMsg('')
    void onSync().then((result) => {
      setSyncBusy(false)
      if (result === null) setSyncMsg(t('pet.syncError'))
      else if (result.copied.length === 0) setSyncMsg(t('pet.syncNone'))
      else setSyncMsg(t('pet.syncDone').replace('{n}', String(result.copied.length)))
    })
  }
  return createElement('li', { style: { ...css.card, ...(open ? css.cardOpen : {}) } },
    createElement('button', { type: 'button', style: css.header, onClick: () => setOpen(!open), 'aria-expanded': open },
      createElement('span', { style: css.headText },
        createElement('span', { style: css.name }, t('pet.title')),
        createElement('span', { style: css.description }, t('pet.description')),
      ),
      createElement(Chevron, { open }),
    ),
    open ? createElement('div', { style: css.body },
      createElement(BooleanField, { label: t('pet.enabled'), value: b('enabled'), onEdit: setBool('enabled'), first: true }),
      createElement(SizeField, { label: t('pet.size'), hint: t('pet.sizeHint'), value: n('size'), onEdit: (v) => set('size', String(v)) }),
      createElement(PetField, { label: t('pet.petId'), hint: t('pet.petIdHint'), value: f('petId'), pets, onEdit: (v) => set('petId', v) }),
      createElement(SyncField, { hint: syncMsg || t('pet.syncHint'), busy: syncBusy, onSync: runSync }),
      createElement(BooleanField, { label: t('pet.alwaysOnTop'), hint: t('pet.alwaysOnTopHint'), value: b('alwaysOnTop'), onEdit: setBool('alwaysOnTop') }),
      createElement(BooleanField, { label: t('pet.rememberPosition'), hint: t('pet.rememberPositionHint'), value: b('rememberPosition'), onEdit: setBool('rememberPosition') }),
    ) : null,
  )
}

/** Client plugin body: seat the settings card. */
export function apply(ctx: ClientContext): void {
  const scope = ctx.settingsScope.bind<Record<string, unknown>>({ namespace: PET_SETTINGS_NS })
  const form = new PetForm(scope)
  const store = form.bind(() => ({
    ...form.shell(),
    fields: {
      enabled: form.field('enabled'),
      size: form.field('size'),
      petId: form.field('petId'),
      alwaysOnTop: form.field('alwaysOnTop'),
      rememberPosition: form.field('rememberPosition'),
    },
  }))
  const actions = form.actions()

  // Live roster from the host state API. Reloading the roster re-publishes the
  // form snapshot so the pet picker reflects synced pets without a page reload.
  const petsRef: { current: Array<{ id: string; displayName: string; source?: string }> } = { current: [] }
  const loadPets = (): void => {
    fetch('/api/pet-codex/state').then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((value: { pets?: Array<{ id: string; displayName: string; source?: string }> }) => {
        petsRef.current = value.pets ?? []
        form.refresh()
      })
      .catch(() => { /* host API unreachable; leave the list empty */ })
  }
  loadPets()

  /** POST /api/pet-codex/sync-codex; null when the request fails. */
  const syncCodex = async (): Promise<{ copied: string[]; skipped: string[] } | null> => {
    try {
      const res = await fetch('/api/pet-codex/sync-codex', { method: 'POST' })
      if (!res.ok) throw new Error(String(res.status))
      const body = await res.json() as { copied?: string[]; skipped?: string[] }
      loadPets()
      return { copied: body.copied ?? [], skipped: body.skipped ?? [] }
    } catch {
      return null
    }
  }

  ctx.slots.inject('settings.plugin.item', () => ctx.slots.register({
    name: 'settings.plugin.item',
    id: 'pet-codex-settings',
    order: 30,
    inject: () => ({ hooks: { petSettingsCard: store }, ...actions, syncCodex }),
  }, (props: unknown) => {
    const face = props as {
      usePetSettingsCard?: (select: (s: unknown) => unknown) => unknown
      set?: (field: string, text: string) => void
      syncCodex?: () => Promise<{ copied: string[]; skipped: string[] } | null>
    }
    const state = face.usePetSettingsCard?.((s) => s) as Parameters<typeof PetSettingsCard>[0]['state'] | undefined
    if (state === undefined) return null
    return createElement(PetSettingsCard, {
      state,
      pets: petsRef.current,
      set: (field, text) => face.set?.(field, text),
      onSync: () => face.syncCodex?.() ?? Promise.resolve(null),
    })
  }))
}
