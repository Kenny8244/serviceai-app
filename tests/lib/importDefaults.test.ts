import { describe, expect, it } from 'vitest'
import {
  applyImportDefaults,
  groupObviousSuppliers,
  importDefaultsSample,
  importDefaultsWorthAsking,
  parseImportDefaultsDraft,
} from '@/lib/importDefaults'
import type { MappedAssetRow } from '@/lib/parseCsv'

function row(partial: Partial<MappedAssetRow> & { name: string }): MappedAssetRow {
  return {
    quantity: 0,
    minQuantity: 0,
    unitCost: null,
    ...partial,
  }
}

describe('importDefaults', () => {
  it('asks when a minimum is missing or supplier spellings differ', () => {
    const rows = [
      row({ name: 'Milk', quantity: 4, supplier: 'Acme' }),
      row({ name: 'Bread', quantity: 2, minQuantity: 1, supplier: 'ACME Inc' }),
    ]
    const sample = importDefaultsSample(rows)
    expect(sample[0].minQuantity).toBeNull()
    expect(sample[1].minQuantity).toBe(1)
    expect(importDefaultsWorthAsking(sample)).toBe(true)
  })

  it('keeps suggested minimums and vendor groups until apply', () => {
    const rows = [
      row({ name: 'Milk', quantity: 4, supplier: 'Acme' }),
      row({ name: 'Bread', quantity: 2, supplier: 'ACME Inc' }),
      row({ name: 'Salt', quantity: 9, minQuantity: 3, supplier: 'Other' }),
    ]
    const sample = importDefaultsSample(rows)
    const draft = parseImportDefaultsDraft(
      {
        minQuantities: [
          { index: 0, minQuantity: 2 },
          { index: 2, minQuantity: 9 },
          { index: 1, minQuantity: 0 },
        ],
        vendorGroups: [{ canonical: 'Acme', aliases: ['Acme', 'ACME Inc', 'Nope'] }],
      },
      sample
    )
    expect(draft.minQuantities).toEqual([{ index: 0, minQuantity: 2 }])
    expect(draft.vendorGroups).toEqual([{ canonical: 'Acme', aliases: ['Acme', 'ACME Inc'] }])

    const applied = applyImportDefaults(rows, draft)
    expect(applied[0]).toMatchObject({ minQuantity: 2, supplier: 'Acme' })
    expect(applied[1]).toMatchObject({ minQuantity: 0, supplier: 'Acme' })
    expect(applied[2]).toMatchObject({ minQuantity: 3, supplier: 'Other' })
    expect(rows[0].minQuantity).toBe(0)
  })

  it('groups supplier spellings that differ by case or a company suffix', () => {
    expect(
      groupObviousSuppliers([
        { supplier: 'Acme Foods' },
        { supplier: 'ACME Foods Inc' },
        { supplier: 'Acme foods' },
        { supplier: 'Harbor Roasters' },
      ])
    ).toEqual([
      {
        canonical: 'Acme Foods',
        aliases: ['Acme Foods', 'ACME Foods Inc'],
      },
    ])
  })
})