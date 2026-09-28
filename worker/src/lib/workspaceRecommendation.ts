import {
  factualWorkspaceRecommendation,
  parseDashboardRecommendation,
  QUIET_WORKSPACE_RECOMMENDATION,
  type DashboardAiRecommendation,
} from '../../../src/lib/aiCopy'
import type { Env } from '../types'
import { geminiConfigured, generateJson } from './gemini'
import type { DashboardAiSnapshot } from './workspaceSnapshot'

const CACHE_TTL_SECONDS = 300

const recommendationSchema = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    detail: { type: 'STRING' },
  },
  required: ['title', 'detail'],
}

async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].slice(0, 8).map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function resolveDashboardRecommendation(
  env: Env,
  workspaceId: string | undefined,
  snapshot: DashboardAiSnapshot
): Promise<DashboardAiRecommendation> {
  if (snapshot.lowStockTotal <= 0 && snapshot.openRequestTotal <= 0) {
    return QUIET_WORKSPACE_RECOMMENDATION
  }

  const factual = factualWorkspaceRecommendation(snapshot.lowStockTotal, snapshot.openRequestTotal)
  if (!geminiConfigured(env) || !workspaceId) return factual

  const cacheKey = `ai-dash:${workspaceId}:${await fingerprint(snapshot)}`
  try {
    const cached = parseDashboardRecommendation(await env.DEMO_KV.get(cacheKey, 'json'))
    if (cached) return cached
  } catch (error) {
    console.error('Dashboard AI cache read failed:', error)
  }

  const raw = await generateJson(env, {
    system: [
      'Write a short note the way a coworker would, not as a status report.',
      'Use only the snapshot. Do not invent counts, SKUs, names, or locations.',
      'title is a short label. detail is one or two sentences.',
      'assetTotal is every item. inventoryValue is the stock value, already formatted.',
      'For a low quantity, name the item and say how many are left and its minQuantity.',
      'When quantity is 0, say you do not have those items by name. Do not say "out of stock". If a total is 0, say that in words and do not mention the number zero.',
      'If you mention how many items or requests, use assetTotal, lowStockTotal, outOfStockTotal, openRequestTotal, and inProgressTotal.',
      'Do not add items with quantity 0 into the low-stock count, or in-progress requests into the open count.',
      'Lists are samples. If a total is larger than its list, say there are more and do not invent the missing names.',
    ].join(' '),
    user: JSON.stringify(snapshot),
    schema: recommendationSchema,
  })
  const parsed = parseDashboardRecommendation(raw)
  if (!parsed) return factual

  try {
    await env.DEMO_KV.put(cacheKey, JSON.stringify(parsed), { expirationTtl: CACHE_TTL_SECONDS })
  } catch (error) {
    console.error('Dashboard AI cache write failed:', error)
  }
  return parsed
}
