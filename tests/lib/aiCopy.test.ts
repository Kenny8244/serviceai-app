import { describe, expect, it } from 'vitest'
import {
  factualAssistantAnswer,
  factualWorkspaceRecommendation,
  instantWorkspaceRecommendation,
  linkifyMentions,
  mentionsForText,
  parseAssistantAnswer,
  parseAssistantProposal,
  parseDashboardRecommendation,
  parseServiceRequestSuggestion,
  matchMentionedAssets,
  pickSuggestAssets,
  QUIET_WORKSPACE_RECOMMENDATION,
  summaryCopiesSource,
  trimAssistantMessages,
} from '@/lib/aiCopy'
import { geminiConfigured, parseGeminiJsonText } from '../../worker/src/lib/gemini'

describe('parseServiceRequestSuggestion', () => {
  it('accepts a category, priority, and summary from the allowed lists', () => {
    expect(
      parseServiceRequestSuggestion({
        category: 'Equipment',
        priority: 'high',
        summary: '  Freezer is warm.  ',
      })
    ).toEqual({
      category: 'Equipment',
      priority: 'high',
      summary: 'Freezer is warm.',
      relatedAssetId: null,
      relatedAssetName: null,
    })
  })

  it('keeps a product link only when the id was in the catalog', () => {
    const catalog = [
      { id: 'freezer-1', name: 'Frozen Aisle Case', sku: 'FRZ-1' },
      { id: 'pasta-1', name: 'Store Brand Pasta', sku: null },
    ]
    expect(
      parseServiceRequestSuggestion(
        {
          category: 'Equipment',
          priority: 'high',
          summary: 'The aisle freezer is warm. Check whether it is still cooling.',
          assetId: 'freezer-1',
        },
        catalog
      )?.relatedAssetName
    ).toBe('Frozen Aisle Case')
    expect(
      parseServiceRequestSuggestion(
        {
          category: 'Equipment',
          priority: 'high',
          summary: 'The aisle freezer is warm. Check whether it is still cooling.',
          assetId: 'made-up',
        },
        catalog
      )?.relatedAssetId
    ).toBeNull()
  })

  it('sends only products that share a word with the request', () => {
    expect(
      pickSuggestAssets(
        [
          { id: 'pasta', name: 'Store Brand Pasta', sku: null },
          { id: 'freezer', name: 'Frozen Aisle Case', sku: 'FRZ-1' },
        ],
        'The frozen aisle case is warm'
      ).map((asset) => asset.id)
    ).toEqual(['freezer'])
  })

  it('returns no products when the question does not name one', () => {
    expect(
      matchMentionedAssets(
        [
          { id: 'oats', name: 'Oat Milk', sku: null },
          { id: 'salt', name: 'Salt', sku: null },
        ],
        'What are we missing?'
      )
    ).toEqual([])
  })

  it('matches a three-letter product word and ignores stop words', () => {
    expect(
      matchMentionedAssets(
        [
          { id: 'lid', name: 'Unpriced Lid', sku: null },
          { id: 'the', name: 'The Napkin', sku: null },
        ],
        'Where is the lid?'
      ).map((asset) => asset.id)
    ).toEqual(['lid'])
  })

  it('caps an unmatched catalog at the first 12 products', () => {
    const assets = Array.from({ length: 20 }, (_, index) => ({
      id: `item-${index}`,
      name: `Item ${index}`,
      sku: null,
    }))
    expect(pickSuggestAssets(assets, 'Freezer in the kitchen is warm')).toHaveLength(12)
  })

  it('rejects a category outside the form list', () => {
    expect(
      parseServiceRequestSuggestion({ category: 'Other', priority: 'low', summary: 'Note' })
    ).toBeNull()
  })

  it('treats a titled restatement as a copy and keeps a real technician note', () => {
    expect(summaryCopiesSource('Freezer in the kitchen is warm.', 'Freezer in the kitchen is warm')).toBe(
      true
    )
    expect(
      summaryCopiesSource(
        'The kitchen freezer is warm. Check that it is still cooling and whether the food needs to be moved.',
        'Freezer in the kitchen is warm'
      )
    ).toBe(false)
  })
})

const quietCounts = {
  lowStock: 0,
  outOfStock: 0,
  openRequests: 0,
  inProgress: 0,
  recentActivity: 0,
}

describe('dashboard recommendation copy', () => {
  it('waits for the fuller note when low stock and open requests are both zero', () => {
    expect(instantWorkspaceRecommendation(0, 0)).toBeNull()
  })

  it('says when open requests could not be checked', () => {
    expect(instantWorkspaceRecommendation(0, null)?.detail).toBe("Open requests couldn't be checked.")
  })

  it('stays quiet only when stock, requests, and the last 24 hours are all empty', () => {
    expect(factualWorkspaceRecommendation(quietCounts)).toEqual(QUIET_WORKSPACE_RECOMMENDATION)
    expect(
      factualWorkspaceRecommendation({ ...quietCounts, outOfStock: 1, outOfStockNames: ['Vanilla Syrup'] }).detail
    ).toBe("You don't have Vanilla Syrup.")
    expect(factualWorkspaceRecommendation({ ...quietCounts, recentActivity: 2 }).detail).toBe(
      '2 requests changed in the last 24 hours.'
    )
  })

  it('does not treat a failed count as zero', () => {
    expect(factualWorkspaceRecommendation({ ...quietCounts, lowStock: null }).detail).toBe(
      "Low stock couldn't be checked."
    )
  })

  it('mentions every stock and request count the assistant can see', () => {
    expect(
      factualAssistantAnswer({
        lowStock: 1,
        outOfStock: 2,
        openRequests: 0,
        inProgress: 1,
        recentActivity: 0,
        outOfStockNames: ['Vanilla Syrup', 'Paper Napkins'],
      })
    ).toBe(
      "1 item is running low, you don't have Vanilla Syrup or Paper Napkins, and 1 request is in progress."
    )
  })

  it('says when none of the counts are raised', () => {
    expect(factualAssistantAnswer(quietCounts)).toBe(QUIET_WORKSPACE_RECOMMENDATION.detail)
  })

  it('uses the live counts without extra claims', () => {
    expect(instantWorkspaceRecommendation(1, 2)?.detail).toBe(
      '1 item is low on stock and 2 requests are open.'
    )
  })

  it('links an exact name and skips a duplicate or a longer word', () => {
    const mentions = mentionsForText('Check Salt and Salted Caramel. Cafe Ice Machine is low.', [
      { name: 'Salt', href: '/assets/salt' },
      { name: 'Salt', href: '/assets/other-salt' },
      { name: 'Cafe Ice Machine', href: '/assets/machine' },
      { name: 'Ice', href: '/assets/ice' },
    ])
    expect(mentions.map((mention) => mention.name)).toEqual(['Cafe Ice Machine', 'Ice'])
    expect(linkifyMentions('Cafe Ice Machine is low.', mentions).filter((span) => span.href)).toEqual([
      { text: 'Cafe Ice Machine', href: '/assets/machine' },
    ])
  })

  it('drops an empty model title', () => {
    expect(parseDashboardRecommendation({ title: '  ', detail: 'Restock milk.' })).toBeNull()
  })

  it('keeps a full dashboard note and clips a longer one on a word', () => {
    const full = 'We also have 5 request events in the last 24 hours.'
    expect(parseDashboardRecommendation({ title: 'Update', detail: full })?.detail).toBe(full)

    const long = `${full} `.repeat(30).trim()
    const parsed = parseDashboardRecommendation({ title: 'Update', detail: long })
    expect(parsed?.detail.length).toBeLessThanOrEqual(600)
    expect(long.startsWith(parsed?.detail ?? '')).toBe(true)
    expect(long[parsed?.detail.length ?? 0]).toBe(' ')
  })
})

describe('workspace assistant messages', () => {
  it('keeps only the latest six turns and drops blanks', () => {
    const raw = Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `  note ${index}  `,
    }))
    raw.push({ role: 'user', content: '   ' })
    expect(trimAssistantMessages(raw).map((message) => message.content)).toEqual([
      'note 2',
      'note 3',
      'note 4',
      'note 5',
      'note 6',
      'note 7',
    ])
  })

  it('cuts each message at 500 characters', () => {
    const [message] = trimAssistantMessages([{ role: 'user', content: 'a'.repeat(600) }])
    expect(message.content).toHaveLength(500)
  })

  it('reads a model answer and drops an empty one', () => {
    expect(parseAssistantAnswer({ answer: '  1 request is open.  ' })).toBe('1 request is open.')
    expect(parseAssistantAnswer({ answer: '   ' })).toBeNull()
  })
})

describe('gemini client helpers', () => {
  it('treats a blank key as not configured', () => {
    expect(geminiConfigured({})).toBe(false)
    expect(geminiConfigured({ GEMINI_API_KEY: '  ' })).toBe(false)
    expect(geminiConfigured({ GEMINI_API_KEY: 'your-key' })).toBe(false)
    expect(geminiConfigured({ GEMINI_API_KEY: 'real-key' })).toBe(true)
  })

  it('parses JSON wrapped in extra text', () => {
    expect(parseGeminiJsonText('note {"title":"Check","detail":"Milk is low."} thanks')).toEqual({
      title: 'Check',
      detail: 'Milk is low.',
    })
  })
})

describe('parseAssistantProposal', () => {
  const candidates = [{ id: 'a-1', name: 'QA Walk-in Freezer A', sku: null }]

  it('reads a draft and links an asset the model was shown', () => {
    expect(
      parseAssistantProposal(
        {
          answer: 'Draft ready.',
          createRequest: {
            title: ' Freezer display flashing ',
            description: 'Feels warmer than normal.',
            category: 'Equipment',
            priority: 'high',
            assetId: 'a-1',
          },
        },
        candidates
      )
    ).toEqual({
      kind: 'create_service_request',
      title: 'Freezer display flashing',
      description: 'Feels warmer than normal.',
      category: 'Equipment',
      priority: 'high',
      relatedAssetId: 'a-1',
      relatedAssetName: 'QA Walk-in Freezer A',
    })
  })

  it('ignores an asset id the model made up and falls back to safe defaults', () => {
    const proposal = parseAssistantProposal(
      { createRequest: { title: 'Leak', description: '', category: 'Plumbing', priority: 'asap', assetId: 'zzz' } },
      candidates
    )
    expect(proposal).toMatchObject({ category: 'General', priority: 'medium', relatedAssetId: null, relatedAssetName: null })
  })

  it('returns null when there is no draft or no title', () => {
    expect(parseAssistantProposal({ answer: 'Hi', createRequest: null })).toBeNull()
    expect(parseAssistantProposal({ createRequest: { title: '  ' } })).toBeNull()
    expect(parseAssistantProposal('nope')).toBeNull()
  })
})
