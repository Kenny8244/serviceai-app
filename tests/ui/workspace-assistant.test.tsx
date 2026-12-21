import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceAssistant } from '@/components/ai/WorkspaceAssistant'
import { apiService, type ServiceRequest } from '@/services/api'

const proposal = {
  kind: 'create_service_request' as const,
  title: 'Freezer display flashing',
  description: 'Feels warmer than normal.',
  category: 'Equipment' as const,
  priority: 'high' as const,
  relatedAssetId: 'a-1',
  relatedAssetName: 'QA Walk-in Freezer A',
}

function openAssistant() {
  render(
    <MemoryRouter>
      <WorkspaceAssistant />
    </MemoryRouter>
  )
  window.dispatchEvent(new Event('openWorkspaceAssistant'))
}

async function ask(text: string) {
  fireEvent.change(await screen.findByLabelText('Question'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('WorkspaceAssistant', () => {
  it('shows a drafted request and creates it only after Create request is clicked', async () => {
    vi.spyOn(apiService, 'queryAIAssistant').mockResolvedValue({
      available: true,
      answer: 'Draft is ready to review.',
      mentions: [],
      proposal,
    })
    const create = vi
      .spyOn(apiService, 'createServiceRequest')
      .mockResolvedValue({ serviceRequest: { id: 'sr-9' } as ServiceRequest })
    openAssistant()

    await ask('Create a request for the freezer')
    expect(await screen.findByText('Freezer display flashing')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Create request' }))
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        title: 'Freezer display flashing',
        description: 'Feels warmer than normal.',
        category: 'Equipment',
        priority: 'high',
        relatedAssetId: 'a-1',
      })
    )
    expect(await screen.findByRole('link', { name: 'Open it' })).toHaveAttribute('href', '/service-requests/sr-9')
  })

  it('creates nothing when the draft is dismissed', async () => {
    vi.spyOn(apiService, 'queryAIAssistant').mockResolvedValue({
      available: true,
      answer: 'Draft is ready to review.',
      mentions: [],
      proposal,
    })
    const create = vi.spyOn(apiService, 'createServiceRequest')
    openAssistant()

    await ask('Create a request for the freezer')
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByText('Draft dismissed. Nothing was created.')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })

  it('tells the person when the AI is unavailable instead of passing a summary off as an answer', async () => {
    vi.spyOn(apiService, 'queryAIAssistant').mockResolvedValue({
      available: false,
      reason: 'model_error',
      answer: '2 requests are in progress.',
      mentions: [],
    })
    openAssistant()

    await ask('Create a request for the freezer')
    expect(await screen.findByText(/AI assistant is unavailable right now/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create request' })).not.toBeInTheDocument()
  })
})
