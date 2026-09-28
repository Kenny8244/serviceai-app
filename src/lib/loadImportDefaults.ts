import {
  groupObviousSuppliers,
  importDefaultsIsEmpty,
  importDefaultsSample,
  importDefaultsWorthAsking,
  normalizeSupplier,
  parseImportDefaultsDraft,
  type ImportDefaultRow,
  type ImportDefaultsDraft,
  type ImportVendorGroup,
} from '@/lib/importDefaults'
import type { MappedAssetRow } from '@/lib/parseCsv'
import { apiService } from '@/services/api'

function withoutGroupedSuppliers(sample: ImportDefaultRow[], groups: ImportVendorGroup[]): ImportDefaultRow[] {
  const grouped = new Set(groups.flatMap((group) => group.aliases.map((alias) => normalizeSupplier(alias))))
  return sample.map((row) =>
    row.supplier && grouped.has(normalizeSupplier(row.supplier)) ? { ...row, supplier: null } : row
  )
}

function mergeVendorGroups(local: ImportVendorGroup[], extra: ImportVendorGroup[]): ImportVendorGroup[] {
  const used = new Set(local.flatMap((group) => group.aliases.map((alias) => normalizeSupplier(alias))))
  const merged = [...local]
  for (const group of extra) {
    const aliases = group.aliases.filter((alias) => !used.has(normalizeSupplier(alias)))
    if (aliases.length < 2) continue
    for (const alias of aliases) used.add(normalizeSupplier(alias))
    merged.push({ canonical: group.canonical, aliases })
  }
  return merged
}

export async function loadImportDefaults(rows: MappedAssetRow[]): Promise<ImportDefaultsDraft | null> {
  const sample = importDefaultsSample(rows)
  if (!importDefaultsWorthAsking(sample)) return null
  const localGroups = groupObviousSuppliers(sample)
  const modelRows = withoutGroupedSuppliers(sample, localGroups)
  const needsMin = modelRows.some((row) => row.minQuantity == null)
  const leftoverSuppliers = new Set(
    modelRows.map((row) => normalizeSupplier(row.supplier)).filter(Boolean)
  )
  if (!needsMin && leftoverSuppliers.size < 2) {
    const draft = { minQuantities: [], vendorGroups: localGroups }
    return importDefaultsIsEmpty(draft) ? null : draft
  }
  const result = await apiService.suggestImportDefaults({ rows: modelRows })
  const modelDraft =
    result.available && result.draft ? parseImportDefaultsDraft(result.draft, modelRows) : null
  const draft = {
    minQuantities: modelDraft?.minQuantities ?? [],
    vendorGroups: mergeVendorGroups(localGroups, modelDraft?.vendorGroups ?? []),
  }
  return importDefaultsIsEmpty(draft) ? null : draft
}
