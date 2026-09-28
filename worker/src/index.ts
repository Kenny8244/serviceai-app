import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { createMiddleware } from 'hono/factory'
import type { Env, StoredUser, Variables } from './types'
import { generateToken, getTokenExpiration, publicUser, verifyToken } from './lib/jwt'
import { generateId, hashPassword, verifyPassword } from './lib/crypto'
import {
  AuthHttpError,
  ensureDemoAccount,
  findAccountById,
  hasSupabaseLogin,
  loginAccount,
  registerAccount,
} from './lib/authAccount'
import {
  VERTICALS,
  createUser,
  ensureDemoServiceRequestSeed,
  findUserByEmail,
  findUserById,
  selectVertical,
} from './lib/store'
import { AssetsHttpError, archiveWorkspaceAsset, countWorkspaceAssetHealth, createWorkspaceAsset, getWorkspaceAsset, listArchivedWorkspaceAssets, listWorkspaceAssets, permanentlyDeleteWorkspaceAsset, updateWorkspaceAsset } from './lib/assets'
import {
  ServiceRequestsHttpError,
  countOpenWorkspaceServiceRequests,
  createWorkspaceServiceRequest,
  getWorkspaceServiceRequest,
  listRecentWorkspaceActivity,
  listWorkspaceServiceRequestActivity,
  listWorkspaceServiceRequests,
  updateWorkspaceServiceRequest,
} from './lib/serviceRequests'
import {
  createWorkspaceObjectType,
  listWorkspaceObjectTypes,
  ObjectTypesHttpError,
  updateWorkspaceObjectType,
} from './lib/objectTypes'
import {
  WorkspacesHttpError,
  assertWorkspaceMembership,
  completeOnboardingWorkspace,
  findWorkspaceForVertical,
  getWorkspacePreferences,
  listWorkspacesForUser,
  listWorkspaceMembers,
  updateWorkspacePreferences,
} from './lib/workspaces'
import { mountGoogleSheetRoutes } from './lib/googleSheetRoutes'
import { syncAllLinkedSheets } from './lib/sheetSync'
import { isValidVerticalId, resolveUserVertical, saveTenantVertical } from './lib/tenantVertical'
import { getSupabaseConfigStatus } from './lib/supabase'
import { readCsvColumnBody, readImportDefaultsBody, readServiceRequestSuggestBody, suggestCsvColumns, suggestImportDefaults, suggestServiceRequest } from './lib/aiSuggest'
import { factualWorkspaceRecommendation, pickSuggestAssets, trimAssistantMessages } from '../../src/lib/aiCopy'
import { geminiConfigured } from './lib/gemini'
import { resolveDashboardRecommendation } from './lib/workspaceRecommendation'
import { answerWorkspaceQuestion } from './lib/workspaceAssistant'
import { listWorkspaceRequestSignals } from './lib/requestSignals'
import { listLowStockSignals } from './lib/stockSignals'
import { loadWorkspaceAiSnapshot } from './lib/workspaceSnapshot'
import {
  AI_FORMS,
  AI_SEARCH_DATA,
  AI_TEMPLATES,
  AI_WORKFLOWS,
  ANALYTICS_OVERVIEW,
  DEFAULT_SETTINGS,
  TEAM_MEMBERS,
  applyLiveAssetStats,
  getDashboardOverview,
} from './lib/mocks'

const app = new Hono<{ Bindings: Env; Variables: Variables }>()

let supabaseConfigWarned = false

app.use('*', async (c, next) => {
  if (!supabaseConfigWarned) {
    const status = getSupabaseConfigStatus(c.env)
    if (!status.supabaseAdminConfigured) {
      console.warn(
        `[serviceai-api] Supabase not fully configured (configured=${status.supabaseConfigured}, admin=${status.supabaseAdminConfigured}). ${status.hint ?? ''}`
      )
    }
    supabaseConfigWarned = true
  }
  await next()
})

app.use('*', async (c, next) => {
  const origins = [c.env.FRONTEND_URL, 'http://localhost:5173', 'https://serviceai-app-1zv.pages.dev', 'https://serviceai-app.pages.dev']
  return cors({
    origin: (origin) => (origins.includes(origin) ? origin : origins[0]),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  })(c, next)
})

const requireAuth = createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
  const header = c.req.header('authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return c.json({ error: 'Access token required' }, 401)

  const payload = await verifyToken(c.env, token)
  if (!payload) return c.json({ error: 'Invalid or expired token' }, 403)

  if (hasSupabaseLogin(c.env)) {
    const account = await findAccountById(c.env, payload.userId)
    if (!account) return c.json({ error: 'User not found' }, 403)
  } else {
    const user = await findUserById(c.env.DEMO_KV, payload.userId)
    if (!user) return c.json({ error: 'User not found' }, 403)
  }

  c.set('user', payload)
  await next()
})

app.get('/health', (c) => {
  const supabase = getSupabaseConfigStatus(c.env)
  return c.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    environment: 'cloudflare-workers',
    supabaseConfigured: supabase.supabaseConfigured,
    supabaseAdminConfigured: supabase.supabaseAdminConfigured,
    geminiConfigured: geminiConfigured(c.env),
    usingDemoFallback: supabase.usingDemoFallback,
    ...(supabase.hint ? { configHint: supabase.hint } : {}),
  })
})

// ── Auth ──────────────────────────────────────────────────────────────────────

app.post('/api/auth/register', async (c) => {
  const body = await c.req.json<{
    email: string
    firstName: string
    lastName: string
    companyName: string
    phoneNumber: string
    jobTitle?: string
    companySize?: string
    industry?: string
    password: string
  }>()

  for (const field of ['email', 'firstName', 'lastName', 'companyName', 'phoneNumber', 'password'] as const) {
    if (!body[field]) return c.json({ error: `${field} is required` }, 400)
  }
  if (body.password.length < 8) return c.json({ error: 'Password must be at least 8 characters long' }, 400)

  if (hasSupabaseLogin(c.env)) {
    try {
      const account = await registerAccount(c.env, body)
      const token = await generateToken(c.env, {
        userId: account.id,
        email: account.email,
        organizationId: account.tenantId,
        workspaceId: account.workspaceId,
      })
      return c.json({
        user: publicUser(account),
        token,
        expiresAt: getTokenExpiration(),
        selectedVertical: null,
        workspaceId: account.workspaceId ?? null,
      }, 201)
    } catch (error) {
      if (error instanceof AuthHttpError) return c.json({ error: error.message }, error.status)
      console.error('Registration error:', error)
      return c.json({ error: 'Internal server error' }, 500)
    }
  }

  const existing = await findUserByEmail(c.env.DEMO_KV, body.email)
  if (existing) return c.json({ error: 'User with this email already exists' }, 409)

  const now = new Date().toISOString()
  const user: StoredUser = {
    id: generateId(),
    email: body.email,
    firstName: body.firstName,
    lastName: body.lastName,
    companyName: body.companyName,
    phoneNumber: body.phoneNumber,
    jobTitle: body.jobTitle,
    companySize: body.companySize,
    industry: body.industry,
    passwordHash: await hashPassword(body.password),
    createdAt: now,
    updatedAt: now,
  }
  await createUser(c.env.DEMO_KV, user)

  const token = await generateToken(c.env, { userId: user.id, email: user.email })
  return c.json({
    user: publicUser(user),
    token,
    expiresAt: getTokenExpiration(),
    selectedVertical: null,
  }, 201)
})

app.post('/api/auth/login', async (c) => {
  const { email, password, rememberMe } = await c.req.json<{
    email: string
    password: string
    rememberMe?: boolean
  }>()
  if (!email || !password) return c.json({ error: 'Email and password are required' }, 400)
  const persist = Boolean(rememberMe)

  if (hasSupabaseLogin(c.env)) {
    try {
      const account = await loginAccount(c.env, email, password)
      const token = await generateToken(
        c.env,
        {
          userId: account.id,
          email: account.email,
          organizationId: account.tenantId,
          workspaceId: account.workspaceId,
        },
        { rememberMe: persist }
      )
      const selectedVertical = await resolveUserVertical(
        c.env,
        c.env.DEMO_KV,
        account.id,
        account.tenantId
      )
      return c.json({
        user: publicUser(account),
        token,
        expiresAt: getTokenExpiration(persist),
        selectedVertical,
        workspaceId: account.workspaceId ?? null,
      })
    } catch (error) {
      if (error instanceof AuthHttpError) return c.json({ error: error.message }, error.status)
      console.error('Login error:', error)
      return c.json({ error: 'Internal server error' }, 500)
    }
  }

  const user = await findUserByEmail(c.env.DEMO_KV, email)
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return c.json({ error: 'Invalid email or password' }, 401)
  }

  const token = await generateToken(c.env, { userId: user.id, email: user.email }, { rememberMe: persist })
  const selectedVertical = await resolveUserVertical(c.env, c.env.DEMO_KV, user.id)
  return c.json({
    user: publicUser(user),
    token,
    expiresAt: getTokenExpiration(persist),
    selectedVertical,
  })
})

app.post('/api/auth/demo', async (c) => {
  if (hasSupabaseLogin(c.env)) {
    try {
      const account = await ensureDemoAccount(c.env)
      await ensureDemoServiceRequestSeed(c.env.DEMO_KV, account.id)
      const token = await generateToken(c.env, {
        userId: account.id,
        email: account.email,
        organizationId: account.tenantId,
        workspaceId: account.workspaceId,
      })
      const selectedVertical = await resolveUserVertical(
        c.env,
        c.env.DEMO_KV,
        account.id,
        account.tenantId
      )
      return c.json({
        user: publicUser(account),
        token,
        expiresAt: getTokenExpiration(),
        selectedVertical,
        workspaceId: account.workspaceId ?? null,
      })
    } catch (error) {
      if (error instanceof AuthHttpError) return c.json({ error: error.message }, error.status)
      console.error('Demo login error:', error)
      return c.json({ error: 'Internal server error' }, 500)
    }
  }

  const email = 'demo@simpleserviceai.com'
  let user = await findUserByEmail(c.env.DEMO_KV, email)
  if (!user) {
    const now = new Date().toISOString()
    user = {
      id: generateId(),
      email,
      firstName: 'Demo',
      lastName: 'User',
      companyName: 'Demo Company',
      phoneNumber: '+1 (555) 123-4567',
      jobTitle: 'Demo Manager',
      companySize: '11-50',
      industry: 'multi',
      passwordHash: await hashPassword('demo123'),
      createdAt: now,
      updatedAt: now,
    }
    await createUser(c.env.DEMO_KV, user)
  }

  await ensureDemoServiceRequestSeed(c.env.DEMO_KV, user.id)
  const token = await generateToken(c.env, { userId: user.id, email: user.email })
  const selectedVertical = await resolveUserVertical(c.env, c.env.DEMO_KV, user.id)
  return c.json({ user: publicUser(user), token, expiresAt: getTokenExpiration(), selectedVertical })
})

// ── Verticals ─────────────────────────────────────────────────────────────────

app.get('/api/verticals', (c) => c.json({ verticals: VERTICALS }))

app.post('/api/verticals/select', requireAuth, async (c) => {
  const { verticalId } = await c.req.json<{ verticalId: string }>()
  if (!verticalId) return c.json({ error: 'Vertical ID is required' }, 400)
  if (!isValidVerticalId(verticalId)) return c.json({ error: 'Invalid vertical' }, 400)
  const user = c.get('user')
  const selected = await selectVertical(c.env.DEMO_KV, user.userId, verticalId)
  await saveTenantVertical(c.env, user.organizationId, verticalId)

  // SCRUM-30: if demo has a workspace tagged for this vertical, activate it
  if (hasSupabaseLogin(c.env)) {
    try {
      const workspace = await findWorkspaceForVertical(c.env, user.userId, verticalId)
      if (workspace) {
        const token = await generateToken(c.env, {
          userId: user.userId,
          email: user.email,
          organizationId: workspace.tenantId || user.organizationId,
          workspaceId: workspace.id,
        })
        return c.json({
          ...selected,
          token,
          expiresAt: getTokenExpiration(),
          workspaceId: workspace.id,
          workspace,
        })
      }
    } catch (error) {
      if (!(error instanceof WorkspacesHttpError && error.status === 503)) {
        console.error('Vertical workspace switch failed:', error)
      }
    }
  }

  return c.json(selected)
})

app.get('/api/verticals/selected', requireAuth, async (c) => {
  const user = c.get('user')
  const selected = await resolveUserVertical(c.env, c.env.DEMO_KV, user.userId, user.organizationId)
  return c.json(selected)
})

// ── Workspaces ────────────────────────────────────────────────────────────────

app.get('/api/workspaces', requireAuth, async (c) => {
  try {
    const workspaces = await listWorkspacesForUser(c.env, c.get('user').userId)
    return c.json({ workspaces })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.get('/api/workspace-members', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const members = await listWorkspaceMembers(c.env, user.userId, user.workspaceId)
    return c.json({ members })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.post('/api/onboarding/workspace', requireAuth, async (c) => {
  try {
    const body = await c.req.json<{ name?: string; description?: string | null }>()
    const user = c.get('user')
    const workspace = await completeOnboardingWorkspace(c.env, user.userId, {
      name: String(body.name ?? ''),
      description: body.description,
    })
    const token = await generateToken(c.env, {
      userId: user.userId,
      email: user.email,
      organizationId: workspace.tenantId || user.organizationId,
      workspaceId: workspace.id,
    })
    return c.json({
      workspace,
      token,
      expiresAt: getTokenExpiration(),
      workspaceId: workspace.id,
    })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.post('/api/workspaces/active', requireAuth, async (c) => {
  try {
    const body = await c.req.json<{ workspaceId?: string }>()
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : ''
    if (!workspaceId) return c.json({ error: 'workspaceId is required' }, 400)

    const user = c.get('user')
    const workspace = await assertWorkspaceMembership(c.env, user.userId, workspaceId)
    const token = await generateToken(c.env, {
      userId: user.userId,
      email: user.email,
      organizationId: workspace.tenantId || user.organizationId,
      workspaceId: workspace.id,
    })
    return c.json({
      workspace,
      token,
      expiresAt: getTokenExpiration(),
      workspaceId: workspace.id,
    })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.get('/api/workspaces/preferences', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const workspaceId = user.workspaceId?.trim()
    if (!workspaceId) {
      return c.json({ error: 'Active workspace is required. Select a workspace first.' }, 400)
    }
    const preferences = await getWorkspacePreferences(c.env, user.userId, workspaceId)
    return c.json(preferences)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.put('/api/workspaces/preferences', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const workspaceId = user.workspaceId?.trim()
    if (!workspaceId) {
      return c.json({ error: 'Active workspace is required. Select a workspace first.' }, 400)
    }
    const body = await c.req.json<{
      businessName?: string
      preferences?: {
        timezone?: string
        language?: string
        notifications?: { email?: boolean; push?: boolean; sms?: boolean }
      }
    }>()
    const preferences = await updateWorkspacePreferences(c.env, user.userId, workspaceId, {
      businessName: body.businessName,
      preferences: body.preferences,
    })
    return c.json(preferences)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

// ── Dashboard ─────────────────────────────────────────────────────────────────

app.get('/api/dashboard/overview', async (c) => {
  const verticalId = c.req.query('verticalId')
  const overview = getDashboardOverview(verticalId)
  const header = c.req.header('authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return c.json(overview)

  const payload = await verifyToken(c.env, token)
  if (!payload) return c.json(overview)

  const [openResult, assetResult, activityResult, stockResult, requestResult] = await Promise.allSettled([
    countOpenWorkspaceServiceRequests(c.env, payload.userId, payload.workspaceId),
    countWorkspaceAssetHealth(c.env, payload.userId, payload.workspaceId),
    listRecentWorkspaceActivity(c.env, payload.userId, payload.workspaceId),
    listLowStockSignals(c.env, payload.userId, payload.workspaceId),
    listWorkspaceRequestSignals(c.env, payload.userId, payload.workspaceId),
  ])

  if (assetResult.status === 'rejected') {
    console.error('Dashboard asset counts failed:', assetResult.reason)
    return c.json({ error: 'Could not load the dashboard' }, 500)
  }

  let stats = overview.stats
  if (openResult.status === 'fulfilled') {
    stats = stats.map((stat) =>
      stat.label === 'Open Service Requests'
        ? { ...stat, value: String(openResult.value), href: '/service-requests?status=open' }
        : stat
    )
  } else {
    console.error('Dashboard open service request count failed:', openResult.reason)
  }

  stats = applyLiveAssetStats(stats, assetResult.value)

  if (stockResult.status === 'rejected') {
    console.error('Dashboard low-stock sample failed:', stockResult.reason)
  }
  if (requestResult.status === 'rejected') {
    console.error('Dashboard open-request sample failed:', requestResult.reason)
  }

  const openRequestTotal =
    openResult.status === 'fulfilled'
      ? openResult.value
      : requestResult.status === 'fulfilled'
        ? requestResult.value.openRequests.length
        : 0
  const aiRecommendation = factualWorkspaceRecommendation(assetResult.value.lowStock, openRequestTotal)

  const liveOverview = { ...overview, stats, aiRecommendation }
  if (activityResult.status === 'fulfilled') {
    return c.json({ ...liveOverview, activities: activityResult.value })
  }

  console.error('Dashboard recent activity failed:', activityResult.reason)
  return c.json(liveOverview)
})

app.get('/api/dashboard/recommendation', requireAuth, async (c) => {
  const user = c.get('user')
  const snapshot = await loadWorkspaceAiSnapshot(c.env, user)
  const aiRecommendation = await resolveDashboardRecommendation(c.env, user.workspaceId, snapshot)
  return c.json({ aiRecommendation })
})

app.get('/api/dashboard/metrics', requireAuth, (c) =>
  c.json({
    metrics: [
      { date: new Date().toISOString().slice(0, 10), users: 23, tickets: 8, completed: 15, satisfaction: 4.8 },
    ],
  })
)

app.get('/api/dashboard/alerts', requireAuth, (c) => c.json({ alerts: [] }))
app.post('/api/dashboard/alerts/:id/read', requireAuth, (c) => c.json({ message: 'Alert marked as read' }))
app.get('/api/dashboard/quick-stats', requireAuth, (c) =>
  c.json({
    totalRevenue: 12450,
    newCustomers: 8,
    serviceRequests: 6,
    systemUptime: 99.9,
    avgResponseTime: '2.3h',
    customerSatisfaction: 4.8,
  })
)
app.get('/api/dashboard/products/count', requireAuth, (c) => c.json({ count: 247 }))
app.get('/api/dashboard/customers/active', requireAuth, (c) => c.json({ count: 89 }))
app.get('/api/dashboard/revenue/monthly', requireAuth, (c) => c.json({ revenue: 12450 }))
app.get('/api/dashboard/activity/recent', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const activities = await listRecentWorkspaceActivity(c.env, user.userId, user.workspaceId)
    return c.json({ activities })
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('Recent activity failed:', error)
    return c.json({ error: 'Could not load recent activity' }, 500)
  }
})
app.post('/api/assistant/query', requireAuth, async (c) => {
  let body: { messages?: unknown }
  try {
    body = await c.req.json<{ messages?: unknown }>()
  } catch {
    return c.json({ error: 'Add a question first.' }, 400)
  }
  const messages = trimAssistantMessages(body.messages)
  if (!messages.some((message) => message.role === 'user')) {
    return c.json({ error: 'Add a question first.' }, 400)
  }
  const user = c.get('user')
  const snapshot = await loadWorkspaceAiSnapshot(c.env, user)
  const result = await answerWorkspaceQuestion(c.env, user, snapshot, messages)
  return c.json(result)
})

app.post('/api/ai/service-request-suggest', requireAuth, async (c) => {
  let body: { title?: unknown; description?: unknown }
  try {
    body = await c.req.json<{ title?: unknown; description?: unknown }>()
  } catch {
    return c.json({ error: 'Add a title or description first.' }, 400)
  }
  const input = readServiceRequestSuggestBody(body)
  if (!input) return c.json({ error: 'Add a title or description first.' }, 400)
  if (!geminiConfigured(c.env)) return c.json({ available: false, suggestion: null })
  const user = c.get('user')
  let candidates: ReturnType<typeof pickSuggestAssets> = []
  try {
    const assets = await listWorkspaceAssets(c.env, user.userId, user.workspaceId)
    candidates = pickSuggestAssets(
      assets.map((asset) => ({ id: asset.id, name: asset.name, sku: asset.sku })),
      `${input.title}\n${input.description}`
    )
  } catch (error) {
    console.error('Suggest asset list failed:', error)
  }
  const suggestion = await suggestServiceRequest(c.env, input.title, input.description, candidates)
  return c.json({ available: true, suggestion })
})

app.post('/api/ai/csv-column-map', requireAuth, async (c) => {
  let body: { headers?: unknown; sampleRows?: unknown }
  try {
    body = await c.req.json<{ headers?: unknown; sampleRows?: unknown }>()
  } catch {
    return c.json({ error: 'Headers are required.' }, 400)
  }
  const input = readCsvColumnBody(body)
  if (!input) return c.json({ error: 'Headers are required.' }, 400)
  if (!geminiConfigured(c.env)) return c.json({ available: false, suggestions: [] })
  const suggestions = await suggestCsvColumns(c.env, input.headers, input.sampleRows)
  return c.json({ available: true, suggestions })
})

app.post('/api/ai/import-defaults', requireAuth, async (c) => {
  let body: { rows?: unknown }
  try {
    body = await c.req.json<{ rows?: unknown }>()
  } catch {
    return c.json({ error: 'Import rows are required.' }, 400)
  }
  const rows = readImportDefaultsBody(body)
  if (!rows) return c.json({ error: 'Import rows are required.' }, 400)
  if (!geminiConfigured(c.env)) return c.json({ available: false, draft: null })
  const draft = await suggestImportDefaults(c.env, rows)
  return c.json({ available: true, draft })
})

// ── Service Requests ──────────────────────────────────────────────────────────

app.get('/api/service-requests', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const serviceRequests = await listWorkspaceServiceRequests(c.env, user.userId, user.workspaceId)
    return c.json({ serviceRequests })
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('List service requests failed:', error)
    return c.json({ error: 'Could not load service requests' }, 500)
  }
})

app.post('/api/service-requests', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const body = await c.req.json<{
      title?: string
      description?: string
      category?: string
      priority?: string
      status?: string
      relatedAssetId?: string | null
      related_asset_id?: string | null
      ownerId?: string | null
      owner_id?: string | null
      watcherIds?: string[]
      watcher_ids?: string[]
    }>()
    const serviceRequest = await createWorkspaceServiceRequest(
      c.env,
      user.userId,
      {
        title: body.title || '',
        description: body.description,
        category: body.category || '',
        priority: body.priority as 'low' | 'medium' | 'high' | 'urgent' | undefined,
        status: body.status as 'open' | 'in_progress' | 'resolved' | 'closed' | undefined,
        relatedAssetId: body.relatedAssetId ?? body.related_asset_id,
        ownerId: body.ownerId !== undefined || body.owner_id !== undefined ? (body.ownerId ?? body.owner_id) : undefined,
        watcherIds: body.watcherIds ?? body.watcher_ids,
      },
      user.workspaceId
    )
    return c.json({ serviceRequest }, 201)
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('Create service request failed:', error)
    return c.json({ error: 'Could not create service request' }, 500)
  }
})

app.get('/api/service-requests/:id/activity', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const activities = await listWorkspaceServiceRequestActivity(
      c.env,
      user.userId,
      c.req.param('id'),
      user.workspaceId
    )
    if (!activities) return c.json({ error: 'Service request not found' }, 404)
    return c.json({ activities })
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('List service request activity failed:', error)
    return c.json({ error: 'Could not load service request activity' }, 500)
  }
})

app.get('/api/service-requests/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const serviceRequest = await getWorkspaceServiceRequest(
      c.env,
      user.userId,
      c.req.param('id'),
      user.workspaceId
    )
    if (!serviceRequest) return c.json({ error: 'Service request not found' }, 404)
    return c.json({ serviceRequest })
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('Get service request failed:', error)
    return c.json({ error: 'Could not load service request' }, 500)
  }
})

app.patch('/api/service-requests/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const body = await c.req.json<{
      title?: string
      description?: string | null
      category?: string
      priority?: string
      status?: string
      relatedAssetId?: string | null
      related_asset_id?: string | null
      ownerId?: string | null
      owner_id?: string | null
      watcherIds?: string[]
      watcher_ids?: string[]
    }>()
    const serviceRequest = await updateWorkspaceServiceRequest(
      c.env,
      user.userId,
      c.req.param('id'),
      {
        title: body.title,
        description: body.description,
        category: body.category,
        priority: body.priority as 'low' | 'medium' | 'high' | 'urgent' | undefined,
        status: body.status as 'open' | 'in_progress' | 'resolved' | 'closed' | undefined,
        relatedAssetId:
          body.relatedAssetId !== undefined || body.related_asset_id !== undefined
            ? (body.relatedAssetId ?? body.related_asset_id)
            : undefined,
        ownerId:
          body.ownerId !== undefined || body.owner_id !== undefined
            ? (body.ownerId ?? body.owner_id)
            : undefined,
        watcherIds: body.watcherIds ?? body.watcher_ids,
      },
      user.workspaceId
    )
    return c.json({ serviceRequest })
  } catch (error) {
    const domain = handleDomainError(error)
    if (domain) return c.json({ error: domain.error }, domain.status)
    console.error('Update service request failed:', error)
    return c.json({ error: 'Could not update service request' }, 500)
  }
})

function handleDomainError(error: unknown) {
  if (
    error instanceof AssetsHttpError ||
    error instanceof ObjectTypesHttpError ||
    error instanceof WorkspacesHttpError ||
    error instanceof ServiceRequestsHttpError
  ) {
    return { error: error.message, status: error.status as 400 | 403 | 404 | 409 | 500 | 503 }
  }
  return null
}

// ── Object types ──────────────────────────────────────────────────────────────

app.get('/api/object-types', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const objectTypes = await listWorkspaceObjectTypes(c.env, user.userId, user.workspaceId)
    return c.json({ objectTypes })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.post('/api/object-types', requireAuth, async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>()
    const user = c.get('user')
    const objectType = await createWorkspaceObjectType(c.env, user.userId, {
      name: String(body.name ?? ''),
      description: typeof body.description === 'string' ? body.description : null,
      isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
    }, user.workspaceId)
    return c.json({ objectType }, 201)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.patch('/api/object-types/:id', requireAuth, async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>()
    const user = c.get('user')
    const objectType = await updateWorkspaceObjectType(c.env, user.userId, c.req.param('id'), {
      name: typeof body.name === 'string' ? body.name : undefined,
      description: body.description === undefined ? undefined : typeof body.description === 'string' ? body.description : null,
      isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
    }, user.workspaceId)
    return c.json({ objectType })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

// ── Assets ────────────────────────────────────────────────────────────────────

app.get('/api/assets', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const assets = await listWorkspaceAssets(c.env, user.userId, user.workspaceId)
    return c.json(assets.filter((a) => a.is_active))
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.get('/api/assets/archived', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const assets = await listArchivedWorkspaceAssets(c.env, user.userId, user.workspaceId)
    return c.json(assets)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.delete('/api/assets/archived/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    await permanentlyDeleteWorkspaceAsset(c.env, user.userId, c.req.param('id'), user.workspaceId)
    return c.json({ success: true })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.get('/api/assets/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    const asset = await getWorkspaceAsset(c.env, user.userId, c.req.param('id'), user.workspaceId)
    if (!asset || !asset.is_active) return c.json({ error: 'Asset not found' }, 404)
    return c.json(asset)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

function assetInputFromBody(body: Record<string, unknown>) {
  const objectTypeIdRaw = body.objectTypeId ?? body.object_type_id
  const customFieldsRaw = body.customFields ?? body.custom_fields
  return {
    name: String(body.name ?? ''),
    objectTypeId: typeof objectTypeIdRaw === 'string' && objectTypeIdRaw.trim() ? objectTypeIdRaw.trim() : null,
    category: typeof body.category === 'string' ? body.category : null,
    sku: typeof body.sku === 'string' ? body.sku : null,
    quantity: body.quantity == null || body.quantity === '' ? undefined : Number(body.quantity),
    minQuantity: body.minQuantity == null || body.minQuantity === '' ? undefined : Number(body.minQuantity),
    unitCost: body.unitCost == null || body.unitCost === '' ? null : Number(body.unitCost),
    supplier: typeof body.supplier === 'string' ? body.supplier : null,
    location: typeof body.location === 'string' ? body.location : null,
    // undefined = omit (keep previous on update); string/null = set/clear
    description: !Object.prototype.hasOwnProperty.call(body, 'description')
      ? undefined
      : typeof body.description === 'string'
        ? body.description
        : null,
    avatar: typeof body.avatar === 'string' ? body.avatar : null,
    customFields: customFieldsRaw && typeof customFieldsRaw === 'object' && !Array.isArray(customFieldsRaw)
      ? (customFieldsRaw as Record<string, unknown>)
      : null,
  }
}

app.post('/api/assets', requireAuth, async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>()
    const user = c.get('user')
    const asset = await createWorkspaceAsset(c.env, user.userId, assetInputFromBody(body), user.workspaceId)
    return c.json(asset, 201)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.put('/api/assets/:id', requireAuth, async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>()
    const user = c.get('user')
    const asset = await updateWorkspaceAsset(
      c.env,
      user.userId,
      c.req.param('id'),
      assetInputFromBody(body),
      user.workspaceId
    )
    return c.json(asset)
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.delete('/api/assets/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user')
    await archiveWorkspaceAsset(c.env, user.userId, c.req.param('id'), user.workspaceId)
    return c.json({ success: true })
  } catch (error) {
    const handled = handleDomainError(error)
    if (handled) return c.json({ error: handled.error }, handled.status)
    throw error
  }
})

app.get('/api/assets/:id/transactions', requireAuth, (c) => c.json([]))
app.post('/api/assets/:id/transactions', requireAuth, (c) => c.json({ id: generateId(), success: true }, 201))

// ── Team ──────────────────────────────────────────────────────────────────────

app.get('/api/team', requireAuth, (c) => c.json({ teamMembers: TEAM_MEMBERS }))
app.post('/api/team', requireAuth, async (c) => {
  const body = await c.req.json<{ name: string; email: string; role: string }>()
  return c.json({ id: generateId(), ...body, status: 'offline' }, 201)
})
app.put('/api/team/:id', requireAuth, (c) => c.json({ message: 'Updated' }))
app.delete('/api/team/:id', requireAuth, (c) => c.json({ message: 'Deleted' }))
app.get('/api/team/stats', requireAuth, (c) => c.json({ totalMembers: TEAM_MEMBERS.length, online: 1 }))
app.post('/api/team/:id/workload', requireAuth, (c) => c.json({ message: 'Workload updated' }))

// ── Analytics ─────────────────────────────────────────────────────────────────

app.get('/api/analytics/overview', requireAuth, (c) => c.json(ANALYTICS_OVERVIEW))
app.get('/api/analytics/performance', requireAuth, (c) =>
  c.json({ trends: [{ day: 'Mon', accuracy: 94, responseTime: 2.1 }] })
)
app.get('/api/analytics/usage', requireAuth, (c) =>
  c.json({ topFeatures: [{ name: 'AI Search', usage: 147, trend: 12 }] })
)
app.get('/api/analytics/predictions', requireAuth, (c) => c.json({ predictions: [] }))
app.post('/api/analytics/refresh', requireAuth, (c) =>
  c.json({ message: 'Analytics refresh initiated', timestamp: new Date().toISOString() })
)
app.get('/api/analytics/reports', requireAuth, (c) => c.json({ reports: [] }))

// ── AI Hub ────────────────────────────────────────────────────────────────────

app.get('/api/ai-hub/workflows', requireAuth, (c) => c.json({ workflows: AI_WORKFLOWS }))
app.post('/api/ai-hub/workflows', requireAuth, async (c) => {
  const body = await c.req.json<{ name: string; description: string; type: string }>()
  return c.json({ id: generateId(), ...body, status: 'active', executions: 0, successRate: 0 }, 201)
})
app.put('/api/ai-hub/workflows/:id', requireAuth, (c) => c.json({ message: 'Updated' }))
app.delete('/api/ai-hub/workflows/:id', requireAuth, (c) => c.json({ message: 'Deleted' }))
app.get('/api/ai-hub/forms', requireAuth, (c) => c.json({ forms: AI_FORMS }))
app.post('/api/ai-hub/forms', requireAuth, async (c) => c.json(await c.req.json(), 201))
app.post('/api/ai-hub/generate', requireAuth, async (c) => {
  const { type, prompt } = await c.req.json<{ type: string; prompt: string }>()
  return c.json({
    content: `Generated ${type} content for: ${prompt}`,
    timestamp: new Date().toISOString(),
  })
})
app.get('/api/ai-hub/templates', requireAuth, (c) => c.json({ templates: AI_TEMPLATES }))

// ── AI Search ─────────────────────────────────────────────────────────────────

app.post('/api/ai-search/search', async (c) => {
  const { query, vertical = 'retail' } = await c.req.json<{ query: string; vertical?: string }>()
  if (!query?.trim()) return c.json({ results: [] })

  const key = vertical === 'store-market' ? 'marketplace' : vertical === 'business' ? 'enterprise' : vertical
  const data = AI_SEARCH_DATA[key] || AI_SEARCH_DATA.retail
  const results = data
    .filter(
      (item) =>
        item.title.toLowerCase().includes(query.toLowerCase()) ||
        item.description.toLowerCase().includes(query.toLowerCase())
    )
    .slice(0, 5)

  return c.json({ query, vertical, results, total: results.length, timestamp: new Date().toISOString() })
})

// ── Settings ──────────────────────────────────────────────────────────────────

app.get('/api/settings', requireAuth, (c) => c.json(DEFAULT_SETTINGS))
app.put('/api/settings', requireAuth, async (c) => c.json({ ...(await c.req.json()), updated: true }))
app.get('/api/settings/organization', requireAuth, (c) =>
  c.json({ name: 'Demo Company', size: '11-50', industry: 'technology' })
)
app.put('/api/settings/organization', requireAuth, async (c) => c.json(await c.req.json()))
app.get('/api/settings/ai-config', requireAuth, (c) =>
  c.json({ model: 'gpt-4', temperature: 0.7, maxTokens: 2048 })
)
app.put('/api/settings/ai-config', requireAuth, async (c) => c.json(await c.req.json()))
app.get('/api/settings/integrations', requireAuth, (c) => c.json({ integrations: [] }))
app.post('/api/settings/integrations', requireAuth, async (c) => c.json(await c.req.json(), 201))

// ── Onboarding ────────────────────────────────────────────────────────────────

app.post('/api/onboarding/start', async (c) => {
  const { userId } = await c.req.json<{ userId: string }>()
  return c.json({
    session: {
      id: generateId(),
      userId,
      currentStep: 'welcome',
      progress: { current: 1, total: 7, percentage: 14, estimatedTimeRemaining: 8 },
      userResponses: {},
      aiRecommendations: [],
      completedSteps: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    currentStep: { id: 'welcome', title: 'Welcome to ServiceAI!', description: 'Let us get started.', fields: [] },
    aiRecommendations: [],
    canSkip: false,
    canGoBack: false,
  })
})

app.get('/api/onboarding/current', (c) =>
  c.json({
    session: null,
    currentStep: { id: 'welcome', title: 'Welcome', description: '', fields: [] },
    aiRecommendations: [],
    canSkip: true,
    canGoBack: false,
  })
)

app.post('/api/onboarding/step', async (c) => c.json({ success: true, nextStep: 'complete' }))
app.post('/api/onboarding/import/analyze', (c) =>
  c.json({
    analysis: {
      fileName: 'upload.csv',
      totalRows: 100,
      validRows: 95,
      errorRows: 5,
      fieldMapping: {},
      suggestedCategories: ['inventory'],
      dataQuality: { completeness: 95, consistency: 90, accuracy: 88 },
      recommendations: ['Review 5 rows with missing SKU values'],
    },
    aiRecommendations: [],
  })
)
app.get('/api/onboarding/preferences/recommendations', (c) =>
  c.json({ recommendations: ['Enable inventory alerts', 'Connect Google Sheets'] })
)
app.post('/api/onboarding/complete', (c) => c.json({ success: true, redirectTo: '/dashboard' }))

mountGoogleSheetRoutes(app, requireAuth)

app.notFound((c) => c.json({ error: 'Route not found' }, 404))

export default {
  fetch: app.fetch.bind(app),
  scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(syncAllLinkedSheets(env))
  },
}
