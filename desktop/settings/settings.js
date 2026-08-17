/**
 * Settings window script — loads the standalone config through the preload
 * bridge, lets the user edit it, and saves through the main process. Also
 * populates the pet picker from the host state API.
 */
const DSH_ORIGIN = (window.dshPet && window.dshPet.dshOrigin) || 'http://127.0.0.1:3080'

const $ = (id) => document.getElementById(id)
let current = null

function applyToForm(config) {
  $('enabled').checked = config.enabled !== false
  $('size').value = config.size ?? 200
  $('sizeVal').textContent = `${$('size').value}px`
  $('alwaysOnTop').checked = config.alwaysOnTop !== false
  $('rememberPosition').checked = config.rememberPosition === true
}

function readFromForm() {
  return {
    enabled: $('enabled').checked,
    size: Number($('size').value),
    petId: $('petId').value,
    alwaysOnTop: $('alwaysOnTop').checked,
    rememberPosition: $('rememberPosition').checked,
  }
}

async function loadPets() {
  const select = $('petId')
  try {
    const res = await fetch(`${DSH_ORIGIN}/api/pet-codex/state`)
    if (!res.ok) throw new Error(String(res.status))
    const state = await res.json()
    const pets = state?.pets ?? []
    select.innerHTML = pets.map((p) => `<option value="${p.id}">${p.displayName}</option>`).join('')
    if (current !== null) select.value = current.petId ?? ''
  } catch {
    select.innerHTML = '<option value="">（无法获取宠物列表）</option>'
  }
}

async function boot() {
  current = await window.dshPet.getConfig()
  applyToForm(current)
  await loadPets()

  $('size').addEventListener('input', () => { $('sizeVal').textContent = `${$('size').value}px` })
  $('discard').addEventListener('click', () => window.close())
  $('save').addEventListener('click', async () => {
    const status = $('status')
    status.className = ''
    status.textContent = ''
    const patch = readFromForm()
    const res = await window.dshPet.saveConfig(patch)
    if (res && res.ok === false) {
      status.className = 'err'
      status.textContent = '保存失败'
      return
    }
    current = { ...current, ...patch }
    status.className = 'ok'
    status.textContent = '已保存'
    setTimeout(() => window.close(), 600)
  })
}

window.addEventListener('dshPetConfig', () => { void boot() })
if (window.dshPet && typeof window.dshPet.getConfig === 'function') void boot()
