import { Button } from '@/components/ui/button'
import type { ImportDefaultsDraft } from '@/lib/importDefaults'

export function ImportDefaultsBanner({
  draft,
  onApply,
  disabled,
}: {
  draft: ImportDefaultsDraft | null
  onApply: () => void
  disabled?: boolean
}) {
  if (!draft) return null
  const minCount = draft.minQuantities.length
  const groups = draft.vendorGroups

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm dark:border-slate-700 dark:bg-slate-900/40">
      <p className="font-medium text-slate-900 dark:text-slate-100">Suggested defaults</p>
      <ul className="mt-2 space-y-1 text-slate-600 dark:text-slate-300">
        {minCount > 0 ? (
          <li>
            Set a minimum quantity on {minCount} {minCount === 1 ? 'item' : 'items'} that {minCount === 1 ? 'does' : 'do'} not
            have one.
          </li>
        ) : null}
        {groups.map((group) => (
          <li key={group.canonical}>
            Treat {group.aliases.join(', ')} as {group.canonical}.
          </li>
        ))}
      </ul>
      <p className="mt-2 text-slate-500 dark:text-slate-400">Nothing is saved until you apply this and import.</p>
      <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onApply} disabled={disabled}>
        Apply defaults
      </Button>
    </div>
  )
}
