import type { Env } from '../types'
import {
  asString,
  loadProfileNames,
  loadWorkspaceContext,
  relatedAsset,
  ServiceRequestsHttpError,
  type AssetRel,
} from './serviceRequests'

const PRIORITIES = new Set(['low', 'medium', 'high', 'urgent'])
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }
const REQUEST_SIGNAL_CAP = 24
const REQUEST_SUMMARY_LIMIT = 160

export type RequestSignal = {
  id: string
  title: string
  priority: string
  status: 'open' | 'in_progress'
  category: string
  summary: string | null
  assetName: string | null
  assignee: string | null
}

export type RequestSignalInput = {
  id?: string | null
  title?: string | null
  description?: string | null
  category?: string | null
  type?: string | null
  priority?: string | null
  status?: string | null
  assetName?: string | null
  assigneeName?: string | null
}

/** Priority order, then the first few. Blank titles are dropped. */
export function prepareRequestSignals(
  rows: readonly RequestSignalInput[],
  status: 'open' | 'in_progress'
): RequestSignal[] {
  return rows
    .filter((row) => row.status === status)
    .map((row) => {
      const title = (row.title ?? '').trim().slice(0, 120)
      const summary = (row.description ?? '').trim().slice(0, REQUEST_SUMMARY_LIMIT)
      const assetName = (row.assetName ?? '').trim().slice(0, 80)
      const assignee = (row.assigneeName ?? '').trim().slice(0, 80)
      return {
        id: (row.id ?? '').trim(),
        title,
        priority: row.priority && PRIORITIES.has(row.priority) ? row.priority : 'medium',
        status,
        category: (row.category ?? '').trim() || (row.type ?? '').trim() || 'General',
        summary: summary || null,
        assetName: assetName || null,
        assignee: assignee || null,
      }
    })
    .filter((row) => row.title)
    .sort((left, right) => (PRIORITY_RANK[left.priority] ?? 9) - (PRIORITY_RANK[right.priority] ?? 9))
    .slice(0, REQUEST_SIGNAL_CAP)
}

export async function listWorkspaceRequestSignals(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<{ openRequests: RequestSignal[]; inProgressRequests: RequestSignal[] }> {
  const empty = { openRequests: [], inProgressRequests: [] }
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return empty

  const { data, error } = await context.admin
    .from('service_requests')
    .select(
      'ticket_id, title, description, category, type, priority, status, assignee, related_asset:objects!related_asset_object_id(name)'
    )
    .eq('workspace_id', context.workspaceId)
    .in('status', ['open', 'in_progress'])
    .order('updated_at', { ascending: false })
    .limit(80)

  if (error) {
    console.error('Failed to list service request signals:', error.message)
    throw new ServiceRequestsHttpError('Could not load service requests.', 500)
  }

  const rows = (data ?? []) as Array<{
    ticket_id?: string | null
    title?: string | null
    description?: string | null
    category?: string | null
    type?: string | null
    priority?: string | null
    status?: string | null
    assignee?: string | null
    related_asset?: AssetRel
  }>
  const names = await loadProfileNames(
    context.admin,
    rows.map((row) => asString(row.assignee) ?? '')
  )
  const inputs: RequestSignalInput[] = rows.map((row) => {
    const assigneeId = asString(row.assignee)
    return {
      id: row.ticket_id,
      title: row.title,
      description: row.description,
      category: row.category,
      type: row.type,
      priority: row.priority,
      status: row.status,
      assetName: relatedAsset(row.related_asset ?? null).name,
      assigneeName: assigneeId ? names.get(assigneeId) ?? null : null,
    }
  })

  return {
    openRequests: prepareRequestSignals(inputs, 'open'),
    inProgressRequests: prepareRequestSignals(inputs, 'in_progress'),
  }
}
