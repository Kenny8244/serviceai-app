import type { MappedAssetRow } from '@/lib/parseCsv'

/**
 * One item typed in by hand (or, later, drafted by the AI assistant on the
 * user's behalf). Everything except the name is optional.
 */
export interface ManualItem {
  id: string
  name: string
  description?: string
  price?: number
  quantity?: number
  category?: string
}

/**
 * Turns manually entered items into the same rows the CSV and Google Sheets
 * imports produce, so all three share one import path (preview, import
 * button, progress). Items without a name are skipped and counted.
 */
export function mapManualItemsToAssets(items: ManualItem[]): { ready: MappedAssetRow[]; skipped: number } {
  const ready: MappedAssetRow[] = []
  let skipped = 0

  for (const item of items) {
    const name = item.name?.trim()
    if (!name) {
      skipped += 1
      continue
    }
    ready.push({
      name,
      description: item.description?.trim() || undefined,
      category: item.category?.trim() || undefined,
      quantity: item.quantity ?? 0,
      minQuantity: 0,
      unitCost: item.price ?? null,
    })
  }

  return { ready, skipped }
}

export function formatPrice(price: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(price)
}
