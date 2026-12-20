import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataImport } from '@/components/import/DataImport'
import * as importJob from '@/lib/assetImportJob'
import { formatPrice, mapManualItemsToAssets } from '@/lib/manualEntry'

function renderImport() {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="/dashboard" element={<DataImport vertical="restaurant" />} />
        <Route path="/assets" element={<div>Assets list</div>} />
      </Routes>
    </MemoryRouter>
  )
}

function addItem(name: string, price: string, quantity: string) {
  fireEvent.click(screen.getByRole('button', { name: /^Add Menu Item$/ }))
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: name } })
  fireEvent.change(screen.getByLabelText('Price'), { target: { value: price } })
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: quantity } })
  const buttons = screen.getAllByRole('button', { name: /^Add Menu Item$/ })
  fireEvent.submit(buttons[buttons.length - 1].closest('form') as HTMLFormElement)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  importJob.resetAssetImport()
})

describe('mapManualItemsToAssets', () => {
  it('maps price to unit cost and skips unnamed items', () => {
    const { ready, skipped } = mapManualItemsToAssets([
      { id: '1', name: ' Romaine ', price: 2.5, quantity: 10, category: 'Produce' },
      { id: '2', name: '   ' },
    ])
    expect(skipped).toBe(1)
    expect(ready).toEqual([
      expect.objectContaining({ name: 'Romaine', unitCost: 2.5, quantity: 10, category: 'Produce' }),
    ])
  })

  it('formats prices with two decimals', () => {
    expect(formatPrice(2.5)).toBe('$2.50')
  })
})

describe('Manual entry in DataImport', () => {
  it('previews added items and starts the import on click, with no false error', () => {
    const start = vi.spyOn(importJob, 'startAssetImport')
    renderImport()
    fireEvent.click(screen.getByRole('button', { name: /Manual Entry/ }))

    addItem('Romaine Lettuce', '2.5', '12')

    expect(screen.queryByText('Could not import that file')).not.toBeInTheDocument()
    expect(screen.getAllByText('Manual Entry Tips:')).toHaveLength(1)
    expect(screen.getAllByText('$2.50').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Import 1 item' }))
    expect(start).toHaveBeenCalledWith(
      [expect.objectContaining({ name: 'Romaine Lettuce', unitCost: 2.5, quantity: 12 })],
      0
    )
  })
})
