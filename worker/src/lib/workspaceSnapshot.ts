import { mentionsForText, type AiMention } from '../../../src/lib/aiCopy'
import type { Env, JwtPayload } from '../types'
import { countWorkspaceAssetHealth } from './assets'
import { formatInventoryValue } from './mocks'
import {
  countInProgressWorkspaceServiceRequests,
  countOpenWorkspaceServiceRequests,
  countWorkspaceActivitySince,
  listRecentWorkspaceActivity,
} from './serviceRequests'
import { listWorkspaceRequestSignals, type RequestSignal } from './requestSignals'
import { listLowStockSignals, type MentionedStock, type StockSignal } from './stockSignals'

const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000
const ACTIVITY_SAMPLE_CAP = 24

export type SnapshotActivity = {
  id: string
  title: string
  detail: string
  createdAt: string
  requestId: string
}

export type DashboardAiSnapshot = {
  assetTotal: number | null
  inventoryValue: string | null
  lowStockTotal: number | null
  outOfStockTotal: number | null
  openRequestTotal: number | null
  inProgressTotal: number | null
  recentActivityTotal: number | null
  lowStock: StockSignal[]
  outOfStock: StockSignal[]
  openRequests: RequestSignal[]
  inProgressRequests: RequestSignal[]
  recentActivity: SnapshotActivity[]
}

export async function loadWorkspaceAiSnapshot(env: Env, user: JwtPayload): Promise<DashboardAiSnapshot> {
  const activitySince = new Date(Date.now() - ACTIVITY_WINDOW_MS).toISOString()
  const [openResult, progressResult, assetResult, stockResult, requestResult, activityCountResult, activityResult] =
    await Promise.allSettled([
      countOpenWorkspaceServiceRequests(env, user.userId, user.workspaceId),
      countInProgressWorkspaceServiceRequests(env, user.userId, user.workspaceId),
      countWorkspaceAssetHealth(env, user.userId, user.workspaceId),
      listLowStockSignals(env, user.userId, user.workspaceId),
      listWorkspaceRequestSignals(env, user.userId, user.workspaceId),
      countWorkspaceActivitySince(env, user.userId, user.workspaceId, activitySince),
      listRecentWorkspaceActivity(env, user.userId, user.workspaceId, ACTIVITY_SAMPLE_CAP, activitySince),
    ])
  const failed = [
    ['open requests', openResult],
    ['in-progress requests', progressResult],
    ['asset health', assetResult],
    ['stock signals', stockResult],
    ['request signals', requestResult],
    ['activity count', activityCountResult],
    ['activity list', activityResult],
  ] as const
  for (const [label, result] of failed) {
    if (result.status === 'rejected') console.error(`Workspace snapshot ${label} failed:`, result.reason)
  }
  const requests = requestResult.status === 'fulfilled' ? requestResult.value : null
  const health = assetResult.status === 'fulfilled' ? assetResult.value : null
  const activity = activityResult.status === 'fulfilled' ? activityResult.value : []
  return {
    assetTotal: health ? health.total : null,
    inventoryValue: health ? formatInventoryValue(health.inventoryValue) : null,
    lowStockTotal: health ? health.lowStock : null,
    outOfStockTotal: stockResult.status === 'fulfilled' ? stockResult.value.outOfStock.total : null,
    openRequestTotal: openResult.status === 'fulfilled' ? openResult.value : null,
    inProgressTotal: progressResult.status === 'fulfilled' ? progressResult.value : null,
    recentActivityTotal: activityCountResult.status === 'fulfilled' ? activityCountResult.value : null,
    lowStock: stockResult.status === 'fulfilled' ? stockResult.value.lowStock.items : [],
    outOfStock: stockResult.status === 'fulfilled' ? stockResult.value.outOfStock.items : [],
    openRequests: requests?.openRequests ?? [],
    inProgressRequests: requests?.inProgressRequests ?? [],
    recentActivity: activity.map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.detail,
      createdAt: item.createdAt,
      requestId: item.requestId,
    })),
  }
}

export function snapshotMentionCandidates(
  snapshot: DashboardAiSnapshot,
  mentionedAssets: MentionedStock[] = []
): Array<{ name: string; href: string }> {
  return [
    ...mentionedAssets.map((item) => ({ name: item.name, href: item.id ? `/assets/${item.id}` : '' })),
    ...snapshot.lowStock.map((item) => ({ name: item.name, href: item.id ? `/assets/${item.id}` : '' })),
    ...snapshot.outOfStock.map((item) => ({ name: item.name, href: item.id ? `/assets/${item.id}` : '' })),
    ...snapshot.openRequests.map((item) => ({ name: item.title, href: item.id ? `/service-requests/${item.id}` : '' })),
    ...snapshot.inProgressRequests.map((item) => ({
      name: item.title,
      href: item.id ? `/service-requests/${item.id}` : '',
    })),
    ...snapshot.recentActivity.map((item) => ({
      name: item.title,
      href: item.requestId ? `/service-requests/${item.requestId}` : '',
    })),
  ]
}

export function mentionsInSnapshotText(
  text: string,
  snapshot: DashboardAiSnapshot,
  mentionedAssets: MentionedStock[] = []
): AiMention[] {
  return mentionsForText(text, snapshotMentionCandidates(snapshot, mentionedAssets))
}
