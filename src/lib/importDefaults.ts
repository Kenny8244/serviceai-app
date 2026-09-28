import type { MappedAssetRow } from './parseCsv'

export type ImportDefaultRow = {
  index: number
  name: string
  quantity: number
  minQuantity: number | null
  supplier: string | null
}

export type ImportMinQuantity = {
  index: number
  minQuantity: number
}

export type ImportVendorGroup = {
  canonical: string
  aliases: string[]
}

export type ImportDefaultsDraft = {
  minQuantities: ImportMinQuantity[]
  vendorGroups: ImportVendorGroup[]
}

const SAMPLE_LIMIT = 40
const NAME_LIMIT = 80
const SUPPLIER_LIMIT = 80
const MIN_QUANTITY_CAP = 10_000

export function normalizeSupplier(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Compact rows that still need a minimum or name a supplier. Capped so the prompt stays small. */
export function importDefaultsSample(rows: MappedAssetRow[]): ImportDefaultRow[] {
  const sample: ImportDefaultRow[] = []
  for (let index = 0; index < rows.length && sample.length < SAMPLE_LIMIT; index += 1) {
    const row = rows[index]
    const minQuantity = row.minQuantity ?? 0
    const supplier = row.supplier?.trim() || null
    const needsMin = !(minQuantity > 0)
    if (!needsMin && !supplier) continue
    sample.push({
      index,
      name: row.name.trim().slice(0, NAME_LIMIT),
      quantity: Number.isFinite(row.quantity) ? row.quantity ?? 0 : 0,
      minQuantity: needsMin ? null : minQuantity,
      supplier: supplier ? supplier.slice(0, SUPPLIER_LIMIT) : null,
    })
  }
  return sample
}

const COMPANY_SUFFIXES = new Set(['inc', 'llc', 'ltd', 'corp', 'co', 'company'])

/** Case, spacing, punctuation, and a trailing company suffix do not make a different vendor. */
export function supplierGroupKey(value: string): string {
  const words = normalizeSupplier(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  while (words.length > 1 && COMPANY_SUFFIXES.has(words[words.length - 1])) words.pop()
  return words.join(' ')
}

/** Groups of supplier spellings that are the same vendor without asking the model. */
export function groupObviousSuppliers(rows: ReadonlyArray<{ supplier: string | null }>): ImportVendorGroup[] {
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const original = row.supplier?.trim()
    if (!original) continue
    const key = supplierGroupKey(original)
    if (!key) continue
    const list = groups.get(key) ?? []
    if (!list.some((item) => normalizeSupplier(item) === normalizeSupplier(original))) list.push(original)
    groups.set(key, list)
  }
  const result: ImportVendorGroup[] = []
  for (const aliases of groups.values()) {
    if (aliases.length < 2) continue
    const canonical = [...aliases].sort((left, right) => left.length - right.length || left.localeCompare(right))[0]
    result.push({ canonical, aliases })
  }
  return result
}

export function importDefaultsWorthAsking(sample: ImportDefaultRow[]): boolean {
  if (sample.some((row) => row.minQuantity == null)) return true
  const suppliers = new Set(sample.map((row) => normalizeSupplier(row.supplier)).filter(Boolean))
  return suppliers.size >= 2
}

export function parseImportDefaultsDraft(raw: unknown, sample: ImportDefaultRow[]): ImportDefaultsDraft {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const byIndex = new Map(sample.map((row) => [row.index, row]))
  const knownSuppliers = new Map<string, string>()
  for (const row of sample) {
    const key = normalizeSupplier(row.supplier)
    if (key && row.supplier && !knownSuppliers.has(key)) knownSuppliers.set(key, row.supplier)
  }

  const minQuantities: ImportMinQuantity[] = []
  const seenIndex = new Set<number>()
  if (Array.isArray(record.minQuantities)) {
    for (const item of record.minQuantities) {
      if (!item || typeof item !== 'object') continue
      const index = (item as { index?: unknown }).index
      const minQuantity = (item as { minQuantity?: unknown }).minQuantity
      if (typeof index !== 'number' || !Number.isInteger(index) || seenIndex.has(index)) continue
      const source = byIndex.get(index)
      if (!source || source.minQuantity != null) continue
      if (typeof minQuantity !== 'number' || !Number.isInteger(minQuantity)) continue
      if (minQuantity < 1 || minQuantity > MIN_QUANTITY_CAP) continue
      seenIndex.add(index)
      minQuantities.push({ index, minQuantity })
    }
  }

  const vendorGroups: ImportVendorGroup[] = []
  const usedAliases = new Set<string>()
  if (Array.isArray(record.vendorGroups)) {
    for (const item of record.vendorGroups) {
      if (!item || typeof item !== 'object') continue
      const canonicalRaw = (item as { canonical?: unknown }).canonical
      const aliasesRaw = (item as { aliases?: unknown }).aliases
      if (typeof canonicalRaw !== 'string' || !Array.isArray(aliasesRaw)) continue
      const canonical = canonicalRaw.trim().slice(0, SUPPLIER_LIMIT)
      if (!canonical) continue
      const aliases: string[] = []
      for (const alias of aliasesRaw) {
        if (typeof alias !== 'string') continue
        const key = normalizeSupplier(alias)
        const original = knownSuppliers.get(key)
        if (!original || usedAliases.has(key)) continue
        usedAliases.add(key)
        aliases.push(original)
      }
      if (aliases.length < 2) {
        for (const alias of aliases) usedAliases.delete(normalizeSupplier(alias))
        continue
      }
      vendorGroups.push({ canonical, aliases })
    }
  }

  return { minQuantities, vendorGroups }
}

export function importDefaultsIsEmpty(draft: ImportDefaultsDraft): boolean {
  return draft.minQuantities.length === 0 && draft.vendorGroups.length === 0
}

export function applyImportDefaults(rows: MappedAssetRow[], draft: ImportDefaultsDraft): MappedAssetRow[] {
  const next = rows.map((row) => ({ ...row }))
  for (const item of draft.minQuantities) {
    const row = next[item.index]
    if (!row || (row.minQuantity ?? 0) > 0) continue
    row.minQuantity = item.minQuantity
  }
  for (const group of draft.vendorGroups) {
    const aliasKeys = new Set(group.aliases.map((alias) => normalizeSupplier(alias)))
    for (const row of next) {
      if (row.supplier && aliasKeys.has(normalizeSupplier(row.supplier))) {
        row.supplier = group.canonical
      }
    }
  }
  return next
}
