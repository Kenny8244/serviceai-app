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
  detail:
    'Nothing is running low, nothing is missing, there are no open or in-progress requests, and no requests changed in the last 24 hours.',
}

export const SUMMARY_UNAVAILABLE: DashboardAiRecommendation = {
  title: 'Workspace check',
  detail: "The workspace summary couldn't be checked.",
}

export type AiMention = {
  name: string
  href: string
}

export type MentionSpan = {
  text: string
  href?: string
}

const SUMMARY_LIMIT = 180
const TITLE_LIMIT = 80
const DETAIL_LIMIT = 600

function clipText(value: string, limit: number): string {
  const text = value.trim()
  if (text.length <= limit) return text
  const clipped = text.slice(0, limit)
  const breakAt = clipped.lastIndexOf(' ')
  return (breakAt > 0 ? clipped.slice(0, breakAt) : clipped).trim()
}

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

const NAME_STOP_WORDS = new Set(['the', 'and', 'for', 'you', 'are', 'was', 'not', 'but'])

function rankTokens(text: string): string[] {
  return normalizeForCompare(text)
    .split(' ')
    .filter((token) => token.length >= 3 && !NAME_STOP_WORDS.has(token))
}

function rankMentionedAssets(assets: readonly SuggestAssetCandidate[], text: string): SuggestAssetCandidate[] {
  const tokens = rankTokens(text)
  const sharesWord = (word: string) =>
    tokens.some(
      (token) => token === word || (token.length >= 5 && word.length >= 5 && token.slice(0, 4) === word.slice(0, 4))
    )
  const score = (candidate: SuggestAssetCandidate) => {
    const words = rankTokens(`${candidate.name} ${candidate.sku ?? ''}`)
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
  const detail = clipText(record.detail, DETAIL_LIMIT)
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

/**
 * A service request the assistant has drafted but NOT created. The person must
 * confirm it in the chat before anything is saved.
 */
export type AssistantRequestProposal = {
  kind: 'create_service_request'
  title: string
  description: string
  category: ServiceRequestCategory
  priority: ServiceRequestPriority
  relatedAssetId: string | null
  relatedAssetName: string | null
}

const PROPOSAL_TITLE_LIMIT = 120
const PROPOSAL_DESCRIPTION_LIMIT = 1000

/** Reads the optional `createRequest` draft from the model's JSON. Returns null when there is no usable draft. */
export function parseAssistantProposal(
  raw: unknown,
  candidates: ReadonlyArray<SuggestAssetCandidate> = []
): AssistantRequestProposal | null {
  const record = asRecord(raw)
  const draft = record ? asRecord(record.createRequest) : null
  if (!draft || typeof draft.title !== 'string') return null
  const title = draft.title.trim().slice(0, PROPOSAL_TITLE_LIMIT)
  if (!title) return null
  const description =
    typeof draft.description === 'string' ? draft.description.trim().slice(0, PROPOSAL_DESCRIPTION_LIMIT) : ''
  const relatedAssetId = resolveSuggestedAsset(draft.assetId, candidates)
  const related = candidates.find((candidate) => candidate.id === relatedAssetId)
  return {
    kind: 'create_service_request',
    title,
    description,
    category: isCategory(draft.category) ? draft.category : 'General',
    priority: isPriority(draft.priority) ? draft.priority : 'medium',
    relatedAssetId,
    relatedAssetName: related?.name ?? null,
  }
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

export type WorkspaceFactCounts = {
  lowStock: number | null
  outOfStock: number | null
  openRequests: number | null
  inProgress: number | null
  recentActivity: number | null
  outOfStockNames?: string[]
}

export function workspaceSnapshotIsQuiet(counts: WorkspaceFactCounts): boolean {
  return (
    counts.lowStock === 0 &&
    counts.outOfStock === 0 &&
    counts.openRequests === 0 &&
    counts.inProgress === 0 &&
    counts.recentActivity === 0
  )
}

function countPhrase(count: number, one: string, many: string): string {
  return count === 1 ? one : many.replace('{n}', String(count))
}

function workspaceFactParts(counts: WorkspaceFactCounts): string[] {
  const parts: string[] = []
  if (counts.lowStock == null) {
    parts.push("low stock couldn't be checked")
  } else if (counts.lowStock > 0) {
    parts.push(countPhrase(counts.lowStock, '1 item is running low', '{n} items are running low'))
  }
  if (counts.outOfStock == null) {
    parts.push("missing items couldn't be checked")
  } else if (counts.outOfStock > 0) {
    const names = (counts.outOfStockNames ?? []).map((name) => name.trim()).filter(Boolean)
    const hidden = counts.outOfStock - names.length
    if (names.length === 0) {
      parts.push(countPhrase(counts.outOfStock, "you don't have 1 item", "you don't have {n} items"))
    } else if (hidden > 0) {
      parts.push(`you don't have ${humanList(names)}, and ${hidden} more`)
    } else {
      parts.push(`you don't have ${humanList(names)}`)
    }
  }
  if (counts.openRequests == null) {
    parts.push("open requests couldn't be checked")
  } else if (counts.openRequests > 0) {
    parts.push(countPhrase(counts.openRequests, '1 request is still open', '{n} requests are still open'))
  }
  if (counts.inProgress == null) {
    parts.push("in-progress requests couldn't be checked")
  } else if (counts.inProgress > 0) {
    parts.push(countPhrase(counts.inProgress, '1 request is in progress', '{n} requests are in progress'))
  }
  if (counts.recentActivity == null) {
    parts.push("request changes from the last 24 hours couldn't be checked")
  } else if (counts.recentActivity > 0) {
    parts.push(
      countPhrase(
        counts.recentActivity,
        '1 request changed in the last 24 hours',
        '{n} requests changed in the last 24 hours'
      )
    )
  }
  return parts
}

function joinFactParts(parts: string[]): string {
  const sentence =
    parts.length <= 1
      ? (parts[0] ?? '')
      : parts.length === 2
        ? `${parts[0]} and ${parts[1]}`
        : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`
}

export function factualAssistantAnswer(counts: WorkspaceFactCounts): string {
  if (workspaceSnapshotIsQuiet(counts)) return QUIET_WORKSPACE_RECOMMENDATION.detail
  const parts = workspaceFactParts(counts)
  if (parts.length === 0) return QUIET_WORKSPACE_RECOMMENDATION.detail
  return joinFactParts(parts)
}

/** Immediate dashboard line from the counts already on the overview. Null waits for the fuller note. */
export function instantWorkspaceRecommendation(
  lowStock: number,
  openRequests: number | null
): DashboardAiRecommendation | null {
  if (lowStock === 0 && openRequests === 0) return null
  const parts: string[] = []
  if (lowStock > 0) {
    parts.push(lowStock === 1 ? '1 item is low on stock' : `${lowStock} items are low on stock`)
  }
  if (openRequests == null) {
    parts.push("open requests couldn't be checked")
  } else if (openRequests > 0) {
    parts.push(openRequests === 1 ? '1 request is open' : `${openRequests} requests are open`)
  }
  if (parts.length === 0) return null
  return { title: 'Workspace check', detail: joinFactParts(parts) }
}

export function factualWorkspaceRecommendation(counts: WorkspaceFactCounts): DashboardAiRecommendation {
  if (workspaceSnapshotIsQuiet(counts)) return QUIET_WORKSPACE_RECOMMENDATION
  return { title: 'Workspace check', detail: factualAssistantAnswer(counts) }
}

/** Names that appear in the text and point at exactly one record. Longer names come first. */
export function mentionsForText(
  text: string,
  candidates: ReadonlyArray<{ name: string; href: string }>
): AiMention[] {
  const hrefsByName = new Map<string, Set<string>>()
  for (const candidate of candidates) {
    const name = candidate.name.trim()
    const href = candidate.href.trim()
    if (!name || !href) continue
    const hrefs = hrefsByName.get(name) ?? new Set<string>()
    hrefs.add(href)
    hrefsByName.set(name, hrefs)
  }
  return [...hrefsByName.entries()]
    .filter(([name, hrefs]) => hrefs.size === 1 && text.includes(name))
    .map(([name, hrefs]) => ({ name, href: [...hrefs][0] }))
    .sort((left, right) => right.name.length - left.name.length)
}

/** Split text so an exact name becomes a link without matching inside a longer word or a longer name. */
export function linkifyMentions(text: string, mentions: readonly AiMention[]): MentionSpan[] {
  const ranges: Array<{ start: number; end: number; href: string }> = []
  const occupied = (start: number, end: number) => ranges.some((range) => start < range.end && end > range.start)
  const isBoundary = (char: string | undefined) => !char || !/[A-Za-z0-9]/.test(char)
  const ordered = [...mentions].sort((left, right) => right.name.length - left.name.length)
  for (const mention of ordered) {
    if (!mention.name) continue
    let from = 0
    while (from < text.length) {
      const start = text.indexOf(mention.name, from)
      if (start < 0) break
      const end = start + mention.name.length
      if (isBoundary(text[start - 1]) && isBoundary(text[end]) && !occupied(start, end)) {
        ranges.push({ start, end, href: mention.href })
      }
      from = start + mention.name.length
    }
  }
  ranges.sort((left, right) => left.start - right.start)
  const spans: MentionSpan[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) spans.push({ text: text.slice(cursor, range.start) })
    spans.push({ text: text.slice(range.start, range.end), href: range.href })
    cursor = range.end
  }
  if (cursor < text.length) spans.push({ text: text.slice(cursor) })
  return spans.length > 0 ? spans : [{ text }]
}
