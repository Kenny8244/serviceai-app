import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DashboardAiSnapshot } from '../../worker/src/lib/workspaceSnapshot'
import type { Env } from '../../worker/src/types'

vi.mock('../../worker/src/lib/gemini', () => ({
  geminiConfigured: (env: { GEMINI_API_KEY?: string }) => Boolean(env.GEMINI_API_KEY),
  generateJson: vi.fn(),
}))
vi.mock('../../worker/src/lib/assets', () => ({
  listWorkspaceAssets: vi.fn(async () => [{ id: 'a-1', name: 'QA Walk-in Freezer A', sku: null }]),
}))
vi.mock('../../worker/src/lib/stockSignals', () => ({
  listMentionedStock: vi.fn(async () => []),
}))

import { generateJson } from '../../worker/src/lib/gemini'
import { answerWorkspaceQuestion } from '../../worker/src/lib/workspaceAssistant'

const snapshot: DashboardAiSnapshot = {
  assetTotal: 3,
  inventoryValue: '$0',
  lowStockTotal: 0,
  outOfStockTotal: 0,
  openRequestTotal: 0,
  inProgressTotal: 2,
  recentActivityTotal: 8,
  lowStock: [],
  outOfStock: [],
  openRequests: [],
  inProgressRequests: [],
  recentActivity: [],
}
const user = { userId: 'u-1', workspaceId: 'w-1' }
const messages = [{ role: 'user' as const, content: 'Create a request for the freezer' }]

afterEach(() => vi.clearAllMocks())

describe('answerWorkspaceQuestion', () => {
  it('turns a model draft into a proposal and does not create anything', async () => {
    vi.mocked(generateJson).mockResolvedValue({
      answer: 'Draft is ready to review.',
      createRequest: {
        title: 'Freezer display flashing',
        description: 'Warmer than normal.',
        category: 'Equipment',
        priority: 'high',
        assetId: 'a-1',
      },
    })
    const result = await answerWorkspaceQuestion({ GEMINI_API_KEY: 'k' } as Env, user, snapshot, messages)
    expect(result.available).toBe(true)
    expect(result.proposal).toMatchObject({ title: 'Freezer display flashing', relatedAssetId: 'a-1', priority: 'high' })
  })

  it('reports why the AI was unavailable when the key is missing', async () => {
    const result = await answerWorkspaceQuestion({} as Env, user, snapshot, messages)
    expect(result).toMatchObject({ available: false, reason: 'not_configured' })
    expect(result.proposal).toBeUndefined()
    expect(generateJson).not.toHaveBeenCalled()
  })

  it('reports a model error when Gemini returns nothing usable', async () => {
    vi.mocked(generateJson).mockResolvedValue(null)
    const result = await answerWorkspaceQuestion({ GEMINI_API_KEY: 'k' } as Env, user, snapshot, messages)
    expect(result).toMatchObject({ available: false, reason: 'model_error' })
  })
})
