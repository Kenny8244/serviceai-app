import {
  parseServiceRequestSuggestion,
  SERVICE_REQUEST_CATEGORIES,
  SERVICE_REQUEST_PRIORITIES,
  summaryCopiesSource,
  type ServiceRequestSuggestion,
  type SuggestAssetCandidate,
} from '../../../src/lib/aiCopy'
import {
  importDefaultsIsEmpty,
  importDefaultsWorthAsking,
  parseImportDefaultsDraft,
  type ImportDefaultRow,
  type ImportDefaultsDraft,
} from '../../../src/lib/importDefaults'
import {
  ASSET_CSV_FIELDS,
  columnIndexMap,
  inspectCsvColumns,
  parseCsvColumnSuggestions,
  type CsvColumnSuggestion,
} from '../../../src/lib/parseCsv'
import type { Env } from '../types'
import { generateJson } from './gemini'

const suggestionSchema = {
  type: 'OBJECT',
  properties: {
    category: { type: 'STRING', enum: [...SERVICE_REQUEST_CATEGORIES] },
    priority: { type: 'STRING', enum: [...SERVICE_REQUEST_PRIORITIES] },
    summary: { type: 'STRING' },
    assetId: { type: 'STRING' },
  },
  required: ['category', 'priority', 'summary', 'assetId'],
}

const columnSchema = {
  type: 'OBJECT',
  properties: {
    columns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          header: { type: 'STRING' },
          field: { type: 'STRING', enum: [...ASSET_CSV_FIELDS] },
        },
        required: ['header', 'field'],
      },
    },
  },
  required: ['columns'],
}

export function readServiceRequestSuggestBody(body: {
  title?: unknown
  description?: unknown
}): { title: string; description: string } | null {
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : ''
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : ''
  if (!title && !description) return null
  return { title, description }
}

export function readCsvColumnBody(body: {
  headers?: unknown
  sampleRows?: unknown
}): { headers: string[]; sampleRows: string[][] } | null {
  if (!Array.isArray(body.headers)) return null
  const headers = body.headers
    .filter((header): header is string => typeof header === 'string')
    .map((header) => header.trim())
    .filter(Boolean)
    .slice(0, 24)
  if (headers.length === 0) return null
  const rowsIn = Array.isArray(body.sampleRows) ? body.sampleRows.slice(0, 2) : []
  const sampleRows = rowsIn.map((row) => {
    const cells = Array.isArray(row) ? row : []
    return headers.map((_, index) => (typeof cells[index] === 'string' ? cells[index].trim().slice(0, 80) : ''))
  })
  return { headers, sampleRows }
}

function suggestionSystem(description: string): string {
  return [
    'You triage an operations service request.',
    `Pick one category from: ${SERVICE_REQUEST_CATEGORIES.join(', ')}.`,
    `Pick one priority from: ${SERVICE_REQUEST_PRIORITIES.join(', ')}.`,
    'The summary is the description a technician will read. Write one or two sentences: what is wrong, and what to check.',
    'Use only details that are in the title or description. Do not add names, times, measurements, or causes that the text does not state.',
    'Never repeat or lightly rephrase the title.',
    description
      ? 'A description is already written. Tighten that text. Do not replace it with the title.'
      : 'The description is empty. Expand the title into that technician note.',
    'assetId links the request to one workspace product. Use a product id only when that product is clearly the thing in the request, including close wording such as freezer and frozen case. Use "" when none match or more than one could fit. Never invent an id.',
  ].join(' ')
}

function suggestionUser(
  title: string,
  description: string,
  candidates: readonly SuggestAssetCandidate[],
  extra?: string
): string {
  const catalog = candidates.length
    ? candidates
        .map((candidate) =>
          [candidate.id, candidate.name, candidate.sku].filter((part) => part).join('\t')
        )
        .join('\n')
    : '(none)'
  return [
    `Title: ${title || '(none)'}`,
    `Description: ${description || '(none)'}`,
    `Products (id, name, sku):\n${catalog}`,
    extra ?? '',
  ]
    .filter(Boolean)
    .join('\n')
}

export async function suggestServiceRequest(
  env: Env,
  title: string,
  description: string,
  candidates: readonly SuggestAssetCandidate[] = []
): Promise<ServiceRequestSuggestion | null> {
  const user = suggestionUser(title, description, candidates)
  const first = parseServiceRequestSuggestion(
    await generateJson(env, { system: suggestionSystem(description), user, schema: suggestionSchema }),
    candidates
  )
  if (!first) return null
  if (summaryCopiesSource(first.summary, title, description)) return { ...first, summary: '' }
  return first
}

export async function suggestCsvColumns(
  env: Env,
  headers: string[],
  sampleRows: string[][]
): Promise<CsvColumnSuggestion[]> {
  const inspection = inspectCsvColumns({ headers, rows: sampleRows })
  if (!inspection.missingName && inspection.ignoredHeaders.length === 0) return []

  const mapped = columnIndexMap(headers)
  const freeFields = ASSET_CSV_FIELDS.filter((field) => mapped[field] == null)
  if (freeFields.length === 0) return []

  const raw = await generateJson(env, {
    system: [
      'Map spreadsheet headers onto inventory fields.',
      `Allowed fields: ${freeFields.join(', ')}.`,
      'Only map a header when its name or sample cells clearly match that field.',
      'Use the header text exactly as given. Omit unrelated headers.',
      inspection.missingName ? 'A name column is still missing; map the best header to name when one exists.' : '',
    ].filter(Boolean).join(' '),
    user: JSON.stringify({
      headers,
      unmappedHeaders: inspection.ignoredHeaders,
      sampleRows,
    }),
    schema: columnSchema,
  })
  return parseCsvColumnSuggestions(raw, headers).filter((suggestion) => freeFields.includes(suggestion.field))
}

const importDefaultsSchema = {
  type: 'OBJECT',
  properties: {
    minQuantities: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'INTEGER' },
          minQuantity: { type: 'INTEGER' },
        },
        required: ['index', 'minQuantity'],
      },
    },
    vendorGroups: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          canonical: { type: 'STRING' },
          aliases: { type: 'ARRAY', items: { type: 'STRING' } },
        },
        required: ['canonical', 'aliases'],
      },
    },
  },
  required: ['minQuantities', 'vendorGroups'],
}

export function readImportDefaultsBody(body: { rows?: unknown }): ImportDefaultRow[] | null {
  if (!Array.isArray(body.rows)) return null
  const rows: ImportDefaultRow[] = []
  for (const item of body.rows.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.index !== 'number' || !Number.isInteger(record.index)) continue
    if (typeof record.name !== 'string' || !record.name.trim()) continue
    const quantity = typeof record.quantity === 'number' && Number.isFinite(record.quantity) ? record.quantity : 0
    const minQuantity =
      typeof record.minQuantity === 'number' && Number.isFinite(record.minQuantity) && record.minQuantity > 0
        ? Math.round(record.minQuantity)
        : null
    const supplier =
      typeof record.supplier === 'string' && record.supplier.trim() ? record.supplier.trim().slice(0, 80) : null
    rows.push({
      index: record.index,
      name: record.name.trim().slice(0, 80),
      quantity,
      minQuantity,
      supplier,
    })
  }
  return rows.length > 0 ? rows : null
}

export async function suggestImportDefaults(
  env: Env,
  rows: ImportDefaultRow[]
): Promise<ImportDefaultsDraft | null> {
  if (!importDefaultsWorthAsking(rows)) return null
  const raw = await generateJson(env, {
    system: [
      'Propose inventory defaults for rows that are about to be imported.',
      'Set minQuantity only when the row\'s minQuantity is null. Use a small whole number that fits the quantity already on the row. Do not invent products.',
      'Group supplier strings only when they are the same vendor spelled differently. canonical is the cleanest of those spellings. Leave unrelated suppliers out.',
      'aliases must be supplier strings from the input.',
    ].join(' '),
    user: JSON.stringify({ rows }),
    schema: importDefaultsSchema,
  })
  const draft = parseImportDefaultsDraft(raw, rows)
  return importDefaultsIsEmpty(draft) ? null : draft
}
