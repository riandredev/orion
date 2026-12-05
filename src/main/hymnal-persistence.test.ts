import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHymnEditorFields } from '../shared/hymnal-stanza-format'
import { normalizeHymnEntry } from '../shared/hymnal-line-split'
import { installLibrary, uninstallLibrary } from './content-bundles'
import { getHymnalIndex, getHymnEntry, invalidateHymnalCache, upsertHymnEntry } from './hymnals'

const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root, isPackaged: false } }))
vi.mock('./projection', () => ({ getMainAppWindow: () => null }))
vi.mock('./paths', () => ({
  hymnalsRoot: () => join(fixture.root, 'app-hymnals'),
  biblesRoot: () => join(fixture.root, 'bibles'),
  imagesRoot: () => join(fixture.root, 'images'),
  mediaRoot: () => join(fixture.root, 'media'),
  orderImagesRoot: () => join(fixture.root, 'order-images'),
  presentationsRoot: () => join(fixture.root, 'presentations')
}))

const hymnalId = 'adventist-1-afrikaans'
const lines = [
  'Buig voor Jehova',
  'met ontsag;',
  'Gee, mensdom,',
  'gee aan Hom die eer;',
  'God het alleen',
  'die oppermag.'
]
const edited = parseHymnEditorFields(1, 'Buig Voor Jehova', `[V1]\n${lines.join('\n')}`)

function bookFiles(id: string, title: string): Record<string, string> {
  const hymn = { id: 'h001', hymnalId: id, number: 1, title, author: 'Author' }
  return {
    'meta.json': JSON.stringify({ id, label: id, language: 'af', source: 'builtin', hymnCount: 1 }),
    'index.json': JSON.stringify({ summaries: [hymn] }),
    'hymns.json': JSON.stringify({ hymns: [{ ...hymn, stanzas: [{ kind: 'verse', verse: 1, lines }] }] })
  }
}

async function stageLibrary(version: string, title: string): Promise<void> {
  const zip = new JSZip()
  for (const id of [hymnalId, 'untouched-hymnal']) {
    for (const [name, body] of Object.entries(bookFiles(id, title))) {
      zip.file(`hymnals/${id}/${name}`, body)
    }
  }
  const library = { id: 'panorama', name: 'Panorama', summary: '', version }
  zip.file('manifest.json', JSON.stringify({ ...library, format: 'orion-bundle', formatVersion: 1 }))
  const bundles = join(fixture.root, 'bundles')
  await mkdir(bundles, { recursive: true })
  await writeFile(join(bundles, 'catalog.json'), JSON.stringify({
    bundles: [{ ...library, downloadUrl: 'https://example.test/panorama.zip' }]
  }))
  const bytes = await zip.generateAsync({ type: 'arraybuffer' })
  vi.stubGlobal('fetch', async () => new Response(bytes))
}

describe('edited hymns', () => {
  beforeEach(async () => {
    fixture.root = await mkdtemp(join(tmpdir(), 'orion-hymnal-test-'))
    invalidateHymnalCache()
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await rm(fixture.root, { recursive: true, force: true })
  })

  it('keeps authored lyric lines after saving, loading from disk, and updating Panorama', async () => {
    await stageLibrary('10', 'Stock title')
    expect(await installLibrary('panorama')).toEqual({ ok: true })
    expect((await getHymnEntry(hymnalId, 'h001'))?.stanzas[0].lines).toHaveLength(3)

    const saved = await upsertHymnEntry(hymnalId, { id: 'h001', ...edited })
    expect(normalizeHymnEntry(saved).stanzas[0].lines).toEqual(lines)
    invalidateHymnalCache()
    expect((await getHymnEntry(hymnalId, 'h001'))?.stanzas[0].lines).toEqual(lines)

    const book = join(fixture.root, 'hymnals', hymnalId)
    const files = ['meta.json', 'index.json', 'hymns.json']
    const savedPackage = await Promise.all(files.map((name) => readFile(join(book, name), 'utf8')))
    await stageLibrary('11', 'Updated stock title')
    expect(await installLibrary('panorama')).toEqual({ ok: true })
    expect(await Promise.all(files.map((name) => readFile(join(book, name), 'utf8')))).toEqual(savedPackage)
    expect(await getHymnEntry('untouched-hymnal', 'h001')).toMatchObject({ title: 'Updated stock title' })
    expect(await getHymnalIndex(hymnalId)).toMatchObject([{ title: edited.title, author: 'Author' }])
    expect(await uninstallLibrary('panorama')).toEqual({ ok: true })
    expect((await getHymnEntry(hymnalId, 'h001'))?.stanzas[0].lines).toEqual(lines)
  })

  it('prefers the saved user copy when an app update replaces the packaged hymnal', async () => {
    const builtin = join(fixture.root, 'app-hymnals', hymnalId)
    await mkdir(builtin, { recursive: true })
    for (const [name, body] of Object.entries(bookFiles(hymnalId, 'Original app title'))) {
      await writeFile(join(builtin, name), body)
    }
    await upsertHymnEntry(hymnalId, { id: 'h001', ...edited })
    for (const [name, body] of Object.entries(bookFiles(hymnalId, 'New app title'))) {
      await writeFile(join(builtin, name), body)
    }
    invalidateHymnalCache()
    expect(await getHymnEntry(hymnalId, 'h001')).toMatchObject({
      title: edited.title,
      stanzas: edited.stanzas
    })
  })
})
