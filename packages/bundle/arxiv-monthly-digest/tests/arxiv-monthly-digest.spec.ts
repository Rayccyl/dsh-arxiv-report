import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { applyEntryPatches, entryListSchema, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'

interface BundleManifest {
  dependencies?: Record<string, string>
  dsh?: { bundle?: { patch?: string } }
}

interface PluginRow {
  id?: string
  name?: string
  config?: Record<string, unknown>
}

const expectedRows = [
  { id: 'arxiv-digest', name: '@deepseek-ai/dsh-arxiv-digest' },
  { id: 'arxiv-digest-local', name: '@deepseek-ai/dsh-arxiv-digest-local' },
  { id: 'delivery', name: '@deepseek-ai/dsh-delivery' },
  { id: 'tool-arxiv-digest', name: '@deepseek-ai/dsh-tool-arxiv-digest' },
  { id: 'tool-arxiv-digest-review', name: '@deepseek-ai/dsh-tool-arxiv-digest-review' },
  { id: 'tool-arxiv-digest-delivery', name: '@deepseek-ai/dsh-tool-arxiv-digest-delivery' },
  { id: 'arxiv-digest-scheduler', name: '@deepseek-ai/dsh-arxiv-digest-scheduler', config: { enabled: false } },
]

const baseOwnedRowIds = [
  'fs-sandbox',
  'sandbox-policy',
  'subagent',
  'tool-workflow',
  'web',
  'web-search-deepseek',
  'workflow-worker-thread',
]

describe('dsh-arxiv-monthly-digest bundle', () => {
  it('declares exactly the arXiv capability-family rows as a parseable patch', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as BundleManifest

    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const parsed = yaml.load(
      readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    )
    if (!Array.isArray(parsed)) throw new TypeError('arXiv bundle patch must parse to a patch list')

    const rows = parsed.flatMap((patch): PluginRow[] =>
      typeof patch === 'object' && patch !== null
        ? (patch as { insert?: PluginRow[] }).insert ?? []
        : [],
    )
    expect(rows).toStrictEqual(expectedRows)
    expect(rows.map(row => row.id)).not.toEqual(expect.arrayContaining(baseOwnedRowIds))
    for (const row of expectedRows) {
      expect(manifest.dependencies).toHaveProperty(row.name)
    }
  })

  it('applies cleanly after base through the shipped patch algorithm', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as BundleManifest
    const parsed = yaml.load(
      readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    )
    if (!Array.isArray(parsed)) throw new TypeError('arXiv bundle patch must parse to a patch list')

    const warnings: string[] = []
    const composed = applyEntryPatches(
      baseOwnedRowIds.map(id => ({ id, name: `@test/${id}` })),
      parsed as PatchOptions[],
      message => warnings.push(message),
    )

    expect(warnings).toEqual([])
    expect(composed.map(row => row.id)).toEqual([
      ...baseOwnedRowIds,
      ...expectedRows.map(row => row.id),
    ])
    expect(composed.slice(0, baseOwnedRowIds.length).map(row => row.name))
      .toEqual(baseOwnedRowIds.map(id => `@test/${id}`))
  })
})
