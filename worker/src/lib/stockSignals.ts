import { matchMentionedAssets } from '../../../src/lib/aiCopy'
import type { Env } from '../types'
import {
  asNumber,
  asRecord,
  asString,
  AssetsHttpError,
  loadWorkspaceContext,
  objectTypeIdsWithQuantity,
} from './assets'
import { listWorkspaceObjectTypes } from './objectTypes'

export type StockSignal = {
  id: string
  name: string
  sku: string | null
  quantity: number
  minQuantity: number
  supplier: string | null
  location: string | null
  category: string | null
}

export type StockSignalInput = {
  id?: string
  name: string
  objectTypeId: string
  quantity: number
  minQuantity: number
  sku?: string | null
  supplier?: string | null
  location?: string | null
  category?: string | null
  typeName?: string | null
}

const STOCK_SIGNAL_CAP = 24

function stockSignal(row: StockSignalInput): StockSignal | null {
  const name = row.name.trim().slice(0, 80)
  if (!name) return null
  const category = row.category?.trim() || row.typeName?.trim() || null
  return {
    id: row.id?.trim() || '',
    name,
    sku: row.sku?.trim().slice(0, 40) || null,
    quantity: row.quantity,
    minQuantity: row.minQuantity,
    supplier: row.supplier?.trim().slice(0, 80) || null,
    location: row.location?.trim().slice(0, 80) || null,
    category: category?.slice(0, 80) || null,
  }
}

/** Low stock is qty > 0 and qty <= min. Out of stock is qty === 0. Lists are capped; totals are not. */
export function partitionStockSignals(
  rows: readonly StockSignalInput[],
  quantityTypeIds: ReadonlySet<string>
): { lowStock: { total: number; items: StockSignal[] }; outOfStock: { total: number; items: StockSignal[] } } {
  const lowStock: StockSignal[] = []
  const outWithMin: StockSignal[] = []
  const outWithoutMin: StockSignal[] = []

  for (const row of rows) {
    if (!quantityTypeIds.has(row.objectTypeId)) continue
    const signal = stockSignal(row)
    if (!signal) continue
    if (signal.quantity > 0 && signal.quantity <= signal.minQuantity) {
      lowStock.push(signal)
      continue
    }
    if (signal.quantity === 0) {
      if (signal.minQuantity > 0) outWithMin.push(signal)
      else outWithoutMin.push(signal)
    }
  }

  lowStock.sort((left, right) => right.minQuantity - right.quantity - (left.minQuantity - left.quantity))
  const byMinThenName = (left: StockSignal, right: StockSignal) =>
    right.minQuantity - left.minQuantity || left.name.localeCompare(right.name)
  outWithMin.sort(byMinThenName)
  outWithoutMin.sort(byMinThenName)
  const outOfStock = [...outWithMin, ...outWithoutMin]

  return {
    lowStock: { total: lowStock.length, items: lowStock.slice(0, STOCK_SIGNAL_CAP) },
    outOfStock: { total: outOfStock.length, items: outOfStock.slice(0, STOCK_SIGNAL_CAP) },
  }
}

/** Low stock matches list status LOW. Also returns out-of-stock items for the assistant snapshot. */
export async function listLowStockSignals(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<{ lowStock: { total: number; items: StockSignal[] }; outOfStock: { total: number; items: StockSignal[] } }> {
  const empty = { lowStock: { total: 0, items: [] }, outOfStock: { total: 0, items: [] } }
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return empty

  const types = await listWorkspaceObjectTypes(env, userId, preferredWorkspaceId)
  const quantityTypeIds = objectTypeIdsWithQuantity(types)
  const typeNames = new Map(types.map((type) => [type.id, type.name]))

  const { data, error } = await context.admin
    .from('objects')
    .select('object_id, name, object_type_id, custom_fields')
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)

  if (error) {
    console.error('Failed to list low-stock assets:', error.message)
    throw new AssetsHttpError('Could not load assets.', 500)
  }

  const rows: StockSignalInput[] = ((data ?? []) as Array<{ object_id?: string; name?: string; object_type_id?: string; custom_fields?: unknown }>).map(
    (row) => {
      const fields = asRecord(row.custom_fields)
      const objectTypeId = row.object_type_id ?? ''
      return {
        id: row.object_id ?? '',
        name: row.name ?? '',
        objectTypeId,
        quantity: asNumber(fields.quantity) ?? 0,
        minQuantity: asNumber(fields.min_quantity) ?? asNumber(fields.minQuantity) ?? 0,
        sku: asString(fields.sku),
        supplier: asString(fields.supplier),
        location: asString(fields.location),
        category: asString(fields.category),
        typeName: typeNames.get(objectTypeId) ?? null,
      }
    }
  )

  return partitionStockSignals(rows, quantityTypeIds)
}

export type MentionedStock = {
  id: string
  name: string
  sku: string | null
  quantity: number | null
  minQuantity: number | null
  supplier: string | null
}

/** Products the question actually names. Healthy stock is included; unmatched names are not. */
export async function listMentionedStock(
  env: Env,
  userId: string,
  preferredWorkspaceId: string | null | undefined,
  text: string
): Promise<MentionedStock[]> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context || !text.trim()) return []

  const types = await listWorkspaceObjectTypes(env, userId, preferredWorkspaceId)
  const quantityTypeIds = objectTypeIdsWithQuantity(types)

  const { data, error } = await context.admin
    .from('objects')
    .select('object_id, name, object_type_id, custom_fields')
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)

  if (error) {
    console.error('Failed to match mentioned assets:', error.message)
    throw new AssetsHttpError('Could not load assets.', 500)
  }

  const rows = (
    (data ?? []) as Array<{ object_id?: string; name?: string; object_type_id?: string; custom_fields?: unknown }>
  ).map((row) => {
    const fields = asRecord(row.custom_fields)
    const tracksQuantity = quantityTypeIds.has(row.object_type_id ?? '')
    return {
      id: row.object_id ?? '',
      name: row.name ?? '',
      sku: asString(fields.sku),
      quantity: tracksQuantity ? (asNumber(fields.quantity) ?? 0) : null,
      minQuantity: tracksQuantity
        ? (asNumber(fields.min_quantity) ?? asNumber(fields.minQuantity) ?? 0)
        : null,
      supplier: asString(fields.supplier),
    }
  })
  const matches = matchMentionedAssets(rows, text)
  const byId = new Map(rows.map((row) => [row.id, row]))
  return matches.flatMap((match) => {
    const row = byId.get(match.id)
    if (!row) return []
    return [
      {
        id: match.id,
        name: match.name,
        sku: match.sku,
        quantity: row.quantity,
        minQuantity: row.minQuantity,
        supplier: row.supplier?.trim().slice(0, 80) || null,
      },
    ]
  })
}
