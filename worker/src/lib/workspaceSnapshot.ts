import type { Env, JwtPayload } from '../types'
import { countWorkspaceAssetHealth } from './assets'
import { formatInventoryValue } from './mocks'
import { countInProgressWorkspaceServiceRequests, countOpenWorkspaceServiceRequests } from './serviceRequests'
import { listWorkspaceRequestSignals, type RequestSignal } from './requestSignals'
import { listLowStockSignals, type StockSignal } from './stockSignals'

export type DashboardAiSnapshot = {
  assetTotal: number
  inventoryValue: string
  lowStockTotal: number
  outOfStockTotal: number
  openRequestTotal: number
  inProgressTotal: number
  lowStock: StockSignal[]
  outOfStock: StockSignal[]
  openRequests: RequestSignal[]
  inProgressRequests: RequestSignal[]
}

export async function loadWorkspaceAiSnapshot(env: Env, user: JwtPayload): Promise<DashboardAiSnapshot> {
  const [openResult, progressResult, assetResult, stockResult, requestResult] = await Promise.allSettled([
    countOpenWorkspaceServiceRequests(env, user.userId, user.workspaceId),
    countInProgressWorkspaceServiceRequests(env, user.userId, user.workspaceId),
    countWorkspaceAssetHealth(env, user.userId, user.workspaceId),
    listLowStockSignals(env, user.userId, user.workspaceId),
    listWorkspaceRequestSignals(env, user.userId, user.workspaceId),
  ])
  const requests = requestResult.status === 'fulfilled' ? requestResult.value : null
  const health = assetResult.status === 'fulfilled' ? assetResult.value : null
  return {
    assetTotal: health?.total ?? 0,
    inventoryValue: formatInventoryValue(health?.inventoryValue ?? 0),
    lowStockTotal: health?.lowStock ?? 0,
    outOfStockTotal: stockResult.status === 'fulfilled' ? stockResult.value.outOfStock.total : 0,
    openRequestTotal:
      openResult.status === 'fulfilled' ? openResult.value : requests ? requests.openRequests.length : 0,
    inProgressTotal:
      progressResult.status === 'fulfilled'
        ? progressResult.value
        : requests
          ? requests.inProgressRequests.length
          : 0,
    lowStock: stockResult.status === 'fulfilled' ? stockResult.value.lowStock.items : [],
    outOfStock: stockResult.status === 'fulfilled' ? stockResult.value.outOfStock.items : [],
    openRequests: requests?.openRequests ?? [],
    inProgressRequests: requests?.inProgressRequests ?? [],
  }
}
