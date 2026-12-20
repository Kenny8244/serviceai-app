import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GetStartedChecklist } from '@/components/dashboard/GetStartedChecklist'
import type { DashboardStat } from '@/services/api'

const emptyStats: DashboardStat[] = [
  { label: 'Ingredients / Inventory', value: '0', iconKey: 'package' },
  { label: 'Open Service Requests', value: '0', iconKey: 'users' },
]

function renderCard(stats: DashboardStat[]) {
  return render(
    <MemoryRouter>
      <GetStartedChecklist stats={stats} addItemLabel="Add Ingredient / Equipment" serviceRequestLabel="Create Restaurant Service Request" />
    </MemoryRouter>
  )
}

describe('GetStartedChecklist', () => {
  beforeEach(() => localStorage.clear())
  afterEach(cleanup)

  it('guides a brand-new workspace', () => {
    renderCard(emptyStats)
    expect(screen.getByText('Get started')).toBeInTheDocument()
    expect(screen.getByText(/0 of 4 done/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Import data/ })).toBeInTheDocument()
  })

  it('goes away once the workspace has items', () => {
    renderCard([{ label: 'Ingredients / Inventory', value: '1,204', iconKey: 'package' }])
    expect(screen.queryByText('Get started')).not.toBeInTheDocument()
  })

  it('can be hidden and stays hidden', () => {
    const { unmount } = renderCard(emptyStats)
    fireEvent.click(screen.getByRole('button', { name: /Hide the getting started guide/ }))
    expect(screen.queryByText('Get started')).not.toBeInTheDocument()
    unmount()
    renderCard(emptyStats)
    expect(screen.queryByText('Get started')).not.toBeInTheDocument()
  })
})
