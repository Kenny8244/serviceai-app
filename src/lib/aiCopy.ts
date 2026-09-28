export const SERVICE_REQUEST_CATEGORIES = ['General', 'Equipment', 'Facility', 'Supplier'] as const
export const SERVICE_REQUEST_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const

export type ServiceRequestCategory = (typeof SERVICE_REQUEST_CATEGORIES)[number]
export type ServiceRequestPriority = (typeof SERVICE_REQUEST_PRIORITIES)[number]

export type ServiceRequestSuggestion = {
  category: ServiceRequestCategory
  priority: ServiceRequestPriority
  summary: string
  relatedAssetId: string | null
  relatedAssetName: string | null
}

export type SuggestAssetCandidate = {
  id: string
  name: string
  sku: string | null
}

export type DashboardAiRecommendation = {
  title: string
  detail: string
}

export const QUIET_WORKSPACE_RECOMMENDATION: DashboardAiRecommendation = {
  title: 'Workspace check',
  detail: 'No low-stock items or open requests to highlight.',
}

const SUMMARY_LIMIT = 180
const TITLE_LIMIT = 80
const DETAIL_LIMIT = 280

function isCategory(value: unknown): value is ServiceRequestCategory {
  return typeof value === 'string' && (SERVICE_REQUEST_CATEGORIES as readonly string[]).includes(value)
}

function isPriority(value: unknown): value is ServiceRequestPriority {
  return typeof value === 'string' && (SERVICE_REQUEST_PRIORITIES as readonly string[]).includes(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function normalizeForCompare(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

/** True when the draft is the title or description with only punctuation or a short tail added. */
export function summaryCopiesSource(summary: string, ...sources: string[]): boolean {
  const text = normalizeForCompare(summary)
  if (!text) return true
  return sources.some((source) => {
    const base = normalizeForCompare(source)
    if (!base) return false
    if (text === base) return true
    if (text.startsWith(base) && text.length - base.length < 24) return true
    if (base.startsWith(text) && base.length - text.length < 12) return true
    return false
  })
}

const SUGGEST_ASSET_MATCH_LIMIT = 8
const SUGGEST_ASSET_FALLBACK_LIMIT = 12

function cleanedSuggestAssets(
  assets: ReadonlyArray<{ id: string; name: string; sku?: string | null }>
): SuggestAssetCandidate[] {
  const seen = new Set<string>()
  const cleaned: SuggestAssetCandidate[] = []
  for (const asset of assets) {
    const id = asset.id.trim()
    const name = asset.name.trim().slice(0, 80)
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    cleaned.push({ id, name, sku: asset.sku?.trim().slice(0, 40) || null })
  }
  return cleaned
}

function rankMentionedAssets(assets: readonly SuggestAssetCandidate[], text: string): SuggestAssetCandidate[] {
  const tokens = normalizeForCompare(text).split(' ').filter((token) => token.length >= 4)
  const sharesWord = (word: string) =>
    tokens.some(
      (token) => token === word || (token.slice(0, 4) === word.slice(0, 4) && token.length >= 5 && word.length >= 5)
    )
  const score = (candidate: SuggestAssetCandidate) => {
    const words = normalizeForCompare(`${candidate.name} ${candidate.sku ?? ''}`)
      .split(' ')
      .filter((token) => token.length >= 4)
    return words.reduce((total, word) => total + (sharesWord(word) ? 1 : 0), 0)
  }
  return assets
    .map((candidate) => ({ candidate, score: score(candidate) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, SUGGEST_ASSET_MATCH_LIMIT)
    .map((item) => item.candidate)
}

/** Products named in the question. No overlap means an empty list. */
export function matchMentionedAssets(
  assets: ReadonlyArray<{ id: string; name: string; sku?: string | null }>,
  text: string
): SuggestAssetCandidate[] {
  return rankMentionedAssets(cleanedSuggestAssets(assets), text)
}

/** Matching products only, capped at 8. With no word overlap, the first 12 in the given order. */
export function pickSuggestAssets(
  assets: ReadonlyArray<{ id: string; name: string; sku?: string | null }>,
  text: string
): SuggestAssetCandidate[] {
  const cleaned = cleanedSuggestAssets(assets)
  const matches = rankMentionedAssets(cleaned, text)
  if (matches.length > 0) return matches
  return cleaned.slice(0, SUGGEST_ASSET_FALLBACK_LIMIT)
}

/** Accept an asset id only when it is one of the products we showed the model. */
export function resolveSuggestedAsset(
  rawId: unknown,
  candidates: ReadonlyArray<{ id: string }>
): string | null {
  if (typeof rawId !== 'string') return null
  const id = rawId.trim()
  if (!id) return null
  return candidates.some((candidate) => candidate.id === id) ? id : null
}

export function parseServiceRequestSuggestion(
  raw: unknown,
  candidates: ReadonlyArray<SuggestAssetCandidate> = []
): ServiceRequestSuggestion | null {
  const record = asRecord(raw)
  if (!record || !isCategory(record.category) || !isPriority(record.priority)) return null
  if (typeof record.summary !== 'string') return null
  const summary = record.summary.trim().slice(0, SUMMARY_LIMIT)
  if (!summary) return null
  const relatedAssetId = resolveSuggestedAsset(record.assetId, candidates)
  const related = candidates.find((candidate) => candidate.id === relatedAssetId)
  return {
    category: record.category,
    priority: record.priority,
    summary,
    relatedAssetId,
    relatedAssetName: related?.name ?? null,
  }
}

export function parseDashboardRecommendation(raw: unknown): DashboardAiRecommendation | null {
  const record = asRecord(raw)
  if (!record || typeof record.title !== 'string' || typeof record.detail !== 'string') return null
  const title = record.title.trim().slice(0, TITLE_LIMIT)
  const detail = record.detail.trim().slice(0, DETAIL_LIMIT)
  if (!title || !detail) return null
  return { title, detail }
}

export type AssistantMessage = {
  role: 'user' | 'assistant'
  content: string
}

const ASSISTANT_HISTORY_LIMIT = 6
const ASSISTANT_MESSAGE_LIMIT = 500
const ASSISTANT_ANSWER_LIMIT = 600

/** Keep the latest few chat turns and drop blank or oversized text. */
export function trimAssistantMessages(raw: unknown): AssistantMessage[] {
  if (!Array.isArray(raw)) return []
  const messages: AssistantMessage[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const role = (item as { role?: unknown }).role
    const content = (item as { content?: unknown }).content
    if (role !== 'user' && role !== 'assistant') continue
    if (typeof content !== 'string') continue
    const text = content.trim().slice(0, ASSISTANT_MESSAGE_LIMIT)
    if (!text) continue
    messages.push({ role, content: text })
  }
  return messages.slice(-ASSISTANT_HISTORY_LIMIT)
}

export function parseAssistantAnswer(raw: unknown): string | null {
  const record = asRecord(raw)
  if (!record || typeof record.answer !== 'string') return null
  const answer = record.answer.trim().slice(0, ASSISTANT_ANSWER_LIMIT)
  return answer || null
}

function humanList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} or ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`
}

export function factualAssistantAnswer(counts: {
  lowStock: number
  outOfStock: number
  openRequests: number
  inProgress: number
  outOfStockNames?: string[]
}): string {
  const parts: string[] = []
  if (counts.lowStock > 0) {
    parts.push(counts.lowStock === 1 ? '1 item is running low' : `${counts.lowStock} items are running low`)
  }
  if (counts.outOfStock > 0) {
    const names = (counts.outOfStockNames ?? []).map((name) => name.trim()).filter(Boolean)
    const hidden = counts.outOfStock - names.length
    if (names.length === 0) {
      parts.push(counts.outOfStock === 1 ? "you don't have 1 item" : `you don't have ${counts.outOfStock} items`)
    } else if (hidden > 0) {
      parts.push(`you don't have ${humanList(names)}, and ${hidden} more`)
    } else {
      parts.push(`you don't have ${humanList(names)}`)
    }
  }
  if (counts.openRequests > 0) {
    parts.push(counts.openRequests === 1 ? '1 request is still open' : `${counts.openRequests} requests are still open`)
  }
  if (counts.inProgress > 0) {
    parts.push(
      counts.inProgress === 1 ? '1 request is in progress' : `${counts.inProgress} requests are in progress`
    )
  }
  if (parts.length === 0) {
    return "Nothing is running low, you aren't missing any tracked items, and there are no open or in-progress requests."
  }
  const sentence = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`
}

export function factualWorkspaceRecommendation(
  lowStock: number,
  openRequests: number
): DashboardAiRecommendation {
  const parts: string[] = []
  if (lowStock > 0) {
    parts.push(lowStock === 1 ? '1 item is low on stock' : `${lowStock} items are low on stock`)
  }
  if (openRequests > 0) {
    parts.push(openRequests === 1 ? '1 request is open' : `${openRequests} requests are open`)
  }
  if (parts.length === 0) return QUIET_WORKSPACE_RECOMMENDATION
  return { title: 'Workspace check', detail: `${parts.join(' and ')}.` }
}
