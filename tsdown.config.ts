import { defineConfig } from 'tsdown'

/** Platform modules the dsh web shell shares into the client module table. */
const CLIENT_PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-runtime',
  '@deepseek-ai/dsh-client-runtime/client',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-settings/client',
]

/** Host-side externals resolved by the dsh profile loader. */
const HOST_EXTERNALS = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/schemastery',
]

export default defineConfig([
  {
    name: 'dsh-pet-codex (host)',
    entry: { index: './src/index.ts' },
    format: ['esm'],
    platform: 'node',
    dts: false,
    clean: false,
    sourcemap: true,
    outDir: 'lib',
    external: HOST_EXTERNALS,
  },
  {
    name: 'dsh-pet-codex/client',
    entry: { client: './src/client/index.ts' },
    format: ['cjs'],
    platform: 'browser',
    dts: false,
    clean: false,
    sourcemap: true,
    outDir: 'lib',
    external: CLIENT_PLATFORM_MODULES,
    noExternal: (id) => (CLIENT_PLATFORM_MODULES.includes(id) ? undefined : true),
    outputOptions: {
      entryFileNames: 'client.mjs',
      banner: 'window.__ModuleLoader__.load({ id: "dsh-pet-codex", factory: (require) => {',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
])
