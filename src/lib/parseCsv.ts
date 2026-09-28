export type CsvTable = {
  headers: string[]
  rows: string[][]
}

export type AssetCsvField =
  | 'name'
  | 'sku'
  | 'category'
  | 'quantity'
  | 'minQuantity'
  | 'unitCost'
  | 'supplier'
  | 'location'
  | 'description'

export type MappedAssetRow = {
  name: string
  sku?: string
  category?: string
  quantity?: number
  minQuantity?: number
  unitCost?: number | null
  supplier?: string
  location?: string
  description?: string
}

export const ASSET_CSV_FIELDS: AssetCsvField[] = [
  'name',
  'sku',
  'category',
  'quantity',
  'minQuantity',
  'unitCost',
  'supplier',
  'location',
  'description',
]

export type CsvColumnSuggestion = {
  header: string
  field: AssetCsvField
}

const FIELD_ALIASES: Record<AssetCsvField, string[]> = {
  name: ['name', 'product_name', 'item_name', 'asset_name', 'title', 'product', 'item'],
  sku: ['sku', 'asset_id', 'code', 'article'],
  category: ['category', 'type'],
  quantity: ['quantity', 'qty', 'stock'],
  minQuantity: ['min_quantity', 'minquantity', 'reorder', 'minimum'],
  unitCost: ['unit_cost', 'unitcost', 'cost', 'price'],
  supplier: ['supplier', 'vendor'],
  location: ['location', 'warehouse'],
  description: ['description', 'notes'],
}

const NAME_COLUMNS = 'name, product_name, item_name, asset_name, title, product, or item'

export const CSV_NAME_HINT =
  `Add a name column (${NAME_COLUMNS}). Optional: sku, asset_id, category, quantity, min_quantity, unit_cost, supplier, location, description.`

export class CsvMapError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CsvMapError'
  }
}

export function missingNameColumnMessage(headers: string[]): string {
  const found = headers.map((header) => header.trim()).filter(Boolean)
  const listed = found.length > 0 ? found.join(', ') : 'none'
  return `No name column found. This file has: ${listed}. Add a column named ${NAME_COLUMNS}.`
}

function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/['"]/g, '').replace(/\s+/g, '_')
}

function parseLine(line: string): string[] {
  return line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''))
}

export function parseCsv(text: string): CsvTable {
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  if (lines.length === 0) {
    throw new Error('CSV file is empty')
  }

  const headers = parseLine(lines[0].replace(/^\uFEFF/, ''))
  const rows = lines.slice(1).map(parseLine)
  return { headers, rows }
}

export function columnIndexMap(headers: string[]): Partial<Record<AssetCsvField, number>> {
  const map: Partial<Record<AssetCsvField, number>> = {}
  const normalized = headers.map(normalizeHeader)

  for (const [field, aliases] of Object.entries(FIELD_ALIASES) as [AssetCsvField, string[]][]) {
    for (const alias of aliases) {
      const index = normalized.findIndex((header) => header === alias)
      if (index >= 0) {
        map[field] = index
        break
      }
    }
  }

  return map
}

function cell(row: string[], index: number | undefined): string {
  if (index == null) return ''
  return (row[index] ?? '').trim()
}

function parseNumber(value: string): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function headersNotImported(headers: string[], columns: Partial<Record<AssetCsvField, number>>): string[] {
  const used = new Set(
    Object.values(columns).filter((index): index is number => index != null)
  )
  return headers.filter((header, index) => header.trim() && !used.has(index))
}

export function inspectCsvColumns(table: CsvTable): {
  missingName: boolean
  ignoredHeaders: string[]
} {
  const columns = columnIndexMap(table.headers)
  return {
    missingName: columns.name == null,
    ignoredHeaders: headersNotImported(table.headers, columns),
  }
}

const SAMPLE_HEADER_LIMIT = 24
const SAMPLE_CELL_LIMIT = 80

export function csvColumnPromptSample(table: CsvTable): { headers: string[]; sampleRows: string[][] } {
  const headers = table.headers.slice(0, SAMPLE_HEADER_LIMIT)
  const sampleRows = table.rows.slice(0, 2).map((row) =>
    headers.map((_, index) => (row[index] ?? '').trim().slice(0, SAMPLE_CELL_LIMIT))
  )
  return { headers, sampleRows }
}

export function mergeCsvColumnSuggestions(
  headers: string[],
  base: Partial<Record<AssetCsvField, number>>,
  suggestions: CsvColumnSuggestion[]
): Partial<Record<AssetCsvField, number>> {
  const next = { ...base }
  const used = new Set(Object.values(next).filter((index): index is number => index != null))
  const normalized = headers.map(normalizeHeader)

  for (const suggestion of suggestions) {
    if (!ASSET_CSV_FIELDS.includes(suggestion.field) || next[suggestion.field] != null) continue
    const index = normalized.findIndex((header) => header === normalizeHeader(suggestion.header))
    if (index < 0 || used.has(index)) continue
    next[suggestion.field] = index
    used.add(index)
  }

  return next
}

export function applicableCsvSuggestions(
  headers: string[],
  suggestions: CsvColumnSuggestion[]
): CsvColumnSuggestion[] {
  const base = columnIndexMap(headers)
  const merged = mergeCsvColumnSuggestions(headers, base, suggestions)
  return suggestions.filter(
    (suggestion) => merged[suggestion.field] != null && merged[suggestion.field] !== base[suggestion.field]
  )
}

export function parseCsvColumnSuggestions(raw: unknown, headers: string[]): CsvColumnSuggestion[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const columns = (raw as { columns?: unknown }).columns
  if (!Array.isArray(columns)) return []

  const headerIndex = new Map(headers.map((header, index) => [normalizeHeader(header), index]))
  const seenFields = new Set<AssetCsvField>()
  const seenHeaders = new Set<number>()
  const suggestions: CsvColumnSuggestion[] = []

  for (const item of columns) {
    if (!item || typeof item !== 'object') continue
    const header = (item as { header?: unknown }).header
    const field = (item as { field?: unknown }).field
    if (typeof header !== 'string' || typeof field !== 'string') continue
    if (!ASSET_CSV_FIELDS.includes(field as AssetCsvField)) continue
    const index = headerIndex.get(normalizeHeader(header))
    if (index == null || seenHeaders.has(index) || seenFields.has(field as AssetCsvField)) continue
    seenHeaders.add(index)
    seenFields.add(field as AssetCsvField)
    suggestions.push({ header: headers[index], field: field as AssetCsvField })
  }

  return suggestions
}

export function mapCsvRowsToAssets(
  table: CsvTable,
  suggestions: CsvColumnSuggestion[] = []
): {
  ready: MappedAssetRow[]
  skipped: number
  ignoredHeaders: string[]
} {
  const columns = suggestions.length
    ? mergeCsvColumnSuggestions(table.headers, columnIndexMap(table.headers), suggestions)
    : columnIndexMap(table.headers)
  if (columns.name == null) {
    throw new CsvMapError(missingNameColumnMessage(table.headers))
  }

  const ready: MappedAssetRow[] = []
  let skipped = 0

  for (const row of table.rows) {
    const name = cell(row, columns.name)
    if (!name) {
      skipped += 1
      continue
    }

    const unitCostRaw = cell(row, columns.unitCost)
    ready.push({
      name,
      sku: cell(row, columns.sku) || undefined,
      category: cell(row, columns.category) || undefined,
      quantity: parseNumber(cell(row, columns.quantity)) ?? 0,
      minQuantity: parseNumber(cell(row, columns.minQuantity)) ?? 0,
      unitCost: unitCostRaw === '' ? null : parseNumber(unitCostRaw) ?? null,
      supplier: cell(row, columns.supplier) || undefined,
      location: cell(row, columns.location) || undefined,
      description: cell(row, columns.description) || undefined,
    })
  }

  return { ready, skipped, ignoredHeaders: headersNotImported(table.headers, columns) }
}
