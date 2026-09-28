import { Button } from '@/components/ui/button'
import type { AssetCsvField, CsvColumnSuggestion } from '@/lib/parseCsv'

const FIELD_LABEL: Record<AssetCsvField, string> = {
  name: 'name',
  sku: 'SKU',
  category: 'category',
  quantity: 'quantity',
  minQuantity: 'min quantity',
  unitCost: 'unit cost',
  supplier: 'supplier',
  location: 'location',
  description: 'description',
}

export function CsvColumnSuggestionBanner({
  suggestions,
  onApply,
  disabled,
}: {
  suggestions: CsvColumnSuggestion[]
  onApply: () => void
  disabled?: boolean
}) {
  if (suggestions.length === 0) return null

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm dark:border-slate-700 dark:bg-slate-900/40">
      <p className="font-medium text-slate-900 dark:text-slate-100">Suggested column mapping</p>
      <ul className="mt-2 space-y-1 text-slate-600 dark:text-slate-300">
        {suggestions.map((suggestion) => (
          <li key={`${suggestion.field}-${suggestion.header}`}>
            {suggestion.header} → {FIELD_LABEL[suggestion.field]}
          </li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onApply} disabled={disabled}>
        Apply mapping
      </Button>
    </div>
  )
}
