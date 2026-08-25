import { defineConfig } from 'tsdown'

const entries = ['index', 'invariant'] as const

/** Build every public plugin entry as an independent ESM bundle. */
export default defineConfig(entries.map(entry => ({
  entry: [`lib/types/${entry}.js`],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})))
