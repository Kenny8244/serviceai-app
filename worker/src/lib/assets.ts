import type { SupabaseClient } from '@supabase/supabase-js'
import type { Asset, Env } from '../types'
import { resolvePreferredWorkspaceId } from './authAccount'
import {
  defaultObjectTypeId,
  ensureWorkspaceObjectTypes,
  findWorkspaceObjectType,
  listWorkspaceObjectTypes,
  ObjectTypesHttpError,
} from './objectTypes'
import { getSupabaseAdmin, SUPABASE_CONFIG_HINT } from './supabase'

const OBJECT_COLUMNS =
  'object_id, name, status, custom_fields, created_at, updated_at, deleted_at, is_deleted, object_type_id, object_types(name)'

export class AssetsHttpError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 500 | 503
  ) {
    super(message)
  }
}

export type CreateAssetInput = {
  name: string
  objectTypeId?: string | null
  category?: string | null
  sku?: string | null
  quantity?: number
  minQuantity?: number
  unitCost?: number | null
  supplier?: string | null
  location?: string | null
  description?: string | null
  avatar?: string | null
  customFields?: Record<string, unknown> | null
}

type ObjectTypeRel = { name?: string | null } | { name?: string | null }[] | null

type ObjectRow = {
  object_id: string
  name: string
  status: string
  custom_fields: unknown
  created_at: string
  updated_at: string
  deleted_at?: string | null
  is_deleted?: boolean | null
  object_type_id: string
  object_types?: ObjectTypeRel
}

function requireAdmin(env: Env): SupabaseClient {
  const admin = getSupabaseAdmin(env)
  if (!admin) {
    throw new AssetsHttpError(`Assets are not configured. ${SUPABASE_CONFIG_HINT}`, 503)
  }
  return admin
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function objectTypeName(rel: ObjectTypeRel): string {
  if (Array.isArray(rel)) return rel[0]?.name?.trim() || ''
  return rel?.name?.trim() || ''
}

export function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export function asNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const AVATAR_MAX_CHARS = 1_500_000
const AVATAR_DATA_URL = /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i

function avatarFromInput(input: CreateAssetInput): string | null {
  if (input.avatar == null || input.avatar === '') return null
  const trimmed = input.avatar.trim()
  if (!trimmed) return null
  if (trimmed.length > AVATAR_MAX_CHARS) {
    throw new AssetsHttpError('Avatar is too large.', 400)
  }
  if (!AVATAR_DATA_URL.test(trimmed)) {
    throw new AssetsHttpError('Avatar must be a JPEG, PNG, WebP, or GIF image.', 400)
  }
  return trimmed
}

function asAvatar(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && AVATAR_DATA_URL.test(trimmed) ? trimmed : null
}

const CORE_CUSTOM_KEYS = new Set(['description', 'avatar', 'category', 'tags'])

function sanitizeCustomFieldBag(raw: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!key || key === 'avatar' || key === 'tags') continue
    if (typeof value === 'boolean') {
      fields[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      fields[key] = value
    } else if (typeof value === 'string') {
      fields[key] = value.trim() || null
    } else if (value == null) {
      fields[key] = null
    }
  }
  return fields
}

function coerceSchemaValue(dataType: string, value: unknown): unknown {
  if (dataType === 'boolean') {
    if (value === true || value === false) return value
    if (value === 'true') return true
    if (value === 'false') return false
    return null
  }
  if (dataType === 'number') return asNumber(value)
  return asString(value)
}

function legacyInputValue(input: CreateAssetInput, name: string): unknown {
  switch (name) {
    case 'sku':
      return input.sku
    case 'quantity':
      return input.quantity
    case 'min_quantity':
      return input.minQuantity
    case 'unit_cost':
      return input.unitCost
    case 'supplier':
      return input.supplier
    case 'location':
      return input.location
    case 'category':
      return input.category
    case 'description':
      return input.description
    default:
      return undefined
  }
}

function customFieldsFromInput(
  input: CreateAssetInput,
  attributes: { name: string; dataType: string }[] = [],
  existing?: Record<string, unknown> | null
): Record<string, unknown> {
  const extras = sanitizeCustomFieldBag(asRecord(input.customFields))
  const previous = asRecord(existing)
  const fields: Record<string, unknown> = {}
  const tags = asTags(previous.tags)
  if (tags) fields.tags = tags

  // undefined = leave unchanged on update; explicit null/'' clears
  fields.description =
    input.description === undefined
      ? (asString(extras.description) ?? asString(previous.description))
      : asString(input.description)
  fields.avatar = input.avatar === undefined ? asAvatar(previous.avatar) : avatarFromInput(input)
  fields.category = asString(input.category) ?? asString(extras.category) ?? asString(previous.category)

  if (attributes.length > 0) {
    for (const attribute of attributes) {
      if (CORE_CUSTOM_KEYS.has(attribute.name)) continue
      const fromExtras = Object.prototype.hasOwnProperty.call(extras, attribute.name)
      const raw = fromExtras ? extras[attribute.name] : legacyInputValue(input, attribute.name)
      fields[attribute.name] = coerceSchemaValue(attribute.dataType, raw)
    }
    return fields
  }

  for (const [key, value] of Object.entries(extras)) {
    fields[key] = value
  }
  return fields
}

function assertRequiredAttributes(
  attributes: { name: string; label: string; dataType: string; required: boolean }[],
  fields: Record<string, unknown>
): void {
  for (const attribute of attributes) {
    if (!attribute.required) continue
    const value = fields[attribute.name]
    if (attribute.dataType === 'boolean') {
      if (value !== true && value !== false) {
        throw new AssetsHttpError(`${attribute.label} is required.`, 400)
      }
      continue
    }
    if (attribute.dataType === 'number') {
      if (asNumber(value) == null) {
        throw new AssetsHttpError(`${attribute.label} is required.`, 400)
      }
      continue
    }
    if (asString(value) == null) {
      throw new AssetsHttpError(`${attribute.label} is required.`, 400)
    }
  }
}

function asTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const tags = value.filter((item): item is string => typeof item === 'string')
  return tags.length > 0 ? tags : null
}

export function mapObjectToAsset(row: ObjectRow, userId: string): Asset {
  const fields = asRecord(row.custom_fields)
  const typeName = objectTypeName(row.object_types ?? null)
  const category = asString(fields.category) || typeName || 'general'

  return {
    id: row.object_id,
    user_id: userId,
    name: row.name || 'Untitled',
    description: asString(fields.description),
    category,
    object_type_id: row.object_type_id,
    object_type_name: typeName,
    sku: asString(fields.sku),
    quantity: asNumber(fields.quantity) ?? 0,
    min_quantity: asNumber(fields.min_quantity) ?? asNumber(fields.minQuantity) ?? 0,
    unit_cost: asNumber(fields.unit_cost) ?? asNumber(fields.unitCost),
    supplier: asString(fields.supplier),
    location: asString(fields.location),
    tags: asTags(fields.tags),
    avatar: asAvatar(fields.avatar),
    custom_fields: fields,
    is_active: row.status === 'active',
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
  }
}

function asCatalogError(error: unknown): never {
  if (error instanceof ObjectTypesHttpError) {
    const status = error.status === 409 ? 400 : error.status
    throw new AssetsHttpError(error.message, status)
  }
  throw error
}

export async function loadWorkspaceContext(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<{ admin: SupabaseClient; workspaceId: string } | null> {
  const admin = requireAdmin(env)
  const workspaceId = await resolvePreferredWorkspaceId(admin, userId, preferredWorkspaceId)
  if (!workspaceId) return null
  return { admin, workspaceId }
}

export async function listWorkspaceAssets(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<Asset[]> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return []

  const { data, error } = await context.admin
    .from('objects')
    .select(OBJECT_COLUMNS)
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)
    .order('updated_at', { ascending: false })

  if (error) {
    console.error('Failed to list assets:', error.message)
    throw new AssetsHttpError('Could not load assets.', 500)
  }

  return ((data ?? []) as ObjectRow[]).map((row) => mapObjectToAsset(row, userId))
}

export type AssetStockSample = {
  objectTypeId: string
  quantity: number
  minQuantity: number
  unitCost?: number | null
}

export function objectTypeIdsWithQuantity(
  types: Array<{ id: string; attributes: Array<{ name: string }> }>
): Set<string> {
  const ids = new Set<string>()
  for (const type of types) {
    if (type.attributes.some((attribute) => attribute.name === 'quantity')) {
      ids.add(type.id)
    }
  }
  return ids
}

export function objectTypeIdsWithUnitCost(
  types: Array<{ id: string; attributes: Array<{ name: string }> }>
): Set<string> {
  const ids = new Set<string>()
  for (const type of types) {
    const names = new Set(type.attributes.map((attribute) => attribute.name))
    if (names.has('quantity') && names.has('unit_cost')) ids.add(type.id)
  }
  return ids
}

function inventoryLineValue(sample: AssetStockSample, costTypeIds: ReadonlySet<string>): number {
  if (!costTypeIds.has(sample.objectTypeId)) return 0
  const cost = sample.unitCost
  if (cost == null || !Number.isFinite(cost) || cost < 0) return 0
  if (!Number.isFinite(sample.quantity) || sample.quantity < 0) return 0
  return sample.quantity * cost
}

/** Total is every non-deleted asset. Low stock matches list status LOW: qty > 0 and qty <= min. */
export function summarizeAssetStock(
  samples: AssetStockSample[],
  quantityTypeIds: ReadonlySet<string>,
  costTypeIds: ReadonlySet<string> = new Set()
): { total: number; lowStock: number; inventoryValue: number } {
  let lowStock = 0
  let inventoryValue = 0
  for (const sample of samples) {
    if (quantityTypeIds.has(sample.objectTypeId) && sample.quantity > 0 && sample.quantity <= sample.minQuantity) {
      lowStock += 1
    }
    inventoryValue += inventoryLineValue(sample, costTypeIds)
  }
  return { total: samples.length, lowStock, inventoryValue }
}

export async function countWorkspaceAssetHealth(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<{ total: number; lowStock: number; inventoryValue: number }> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return { total: 0, lowStock: 0, inventoryValue: 0 }

  const types = await listWorkspaceObjectTypes(env, userId, preferredWorkspaceId)
  const quantityTypeIds = objectTypeIdsWithQuantity(types)
  const costTypeIds = objectTypeIdsWithUnitCost(types)

  const { data, error } = await context.admin
    .from('objects')
    .select('object_type_id, custom_fields')
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)

  if (error) {
    console.error('Failed to count assets:', error.message)
    throw new AssetsHttpError('Could not load assets.', 500)
  }

  const samples: AssetStockSample[] = ((data ?? []) as Array<{ object_type_id?: string; custom_fields?: unknown }>).map(
    (row) => {
      const fields = asRecord(row.custom_fields)
      return {
        objectTypeId: row.object_type_id ?? '',
        quantity: asNumber(fields.quantity) ?? 0,
        minQuantity: asNumber(fields.min_quantity) ?? asNumber(fields.minQuantity) ?? 0,
        unitCost: asNumber(fields.unit_cost) ?? asNumber(fields.unitCost),
      }
    }
  )

  return summarizeAssetStock(samples, quantityTypeIds, costTypeIds)
}

export async function getWorkspaceAsset(
  env: Env,
  userId: string,
  assetId: string,
  preferredWorkspaceId?: string | null
): Promise<Asset | null> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return null

  const { data, error } = await context.admin
    .from('objects')
    .select(OBJECT_COLUMNS)
    .eq('workspace_id', context.workspaceId)
    .eq('object_id', assetId)
    .eq('is_deleted', false)
    .maybeSingle()

  if (error) {
    console.error('Failed to load asset:', error.message)
    throw new AssetsHttpError('Could not load assets.', 500)
  }

  if (!data) return null
  return mapObjectToAsset(data as ObjectRow, userId)
}

async function resolveObjectTypeId(
  env: Env,
  userId: string,
  admin: SupabaseClient,
  workspaceId: string,
  requestedId?: string | null,
  allowInactiveId?: string | null,
  preferredWorkspaceId?: string | null
): Promise<string> {
  try {
    await ensureWorkspaceObjectTypes(admin, workspaceId)
  } catch (error) {
    asCatalogError(error)
  }

  if (requestedId) {
    let type
    try {
      type = await findWorkspaceObjectType(admin, workspaceId, requestedId)
    } catch (error) {
      asCatalogError(error)
    }
    if (!type) throw new AssetsHttpError('Object type not found.', 400)
    if (!type.isActive && type.id !== allowInactiveId) {
      throw new AssetsHttpError('Object type is not active.', 400)
    }
    return type.id
  }

  let types
  try {
    types = await listWorkspaceObjectTypes(env, userId, preferredWorkspaceId)
  } catch (error) {
    asCatalogError(error)
  }
  const fallbackId = defaultObjectTypeId(types)
  if (!fallbackId) throw new AssetsHttpError('No object types available.', 400)
  return fallbackId
}

export async function createWorkspaceAsset(
  env: Env,
  userId: string,
  input: CreateAssetInput,
  preferredWorkspaceId?: string | null
): Promise<Asset> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) {
    throw new AssetsHttpError('No workspace found for this account.', 400)
  }

  const name = input.name.trim()
  if (!name) {
    throw new AssetsHttpError('Name is required.', 400)
  }

  const typeId = await resolveObjectTypeId(
    env,
    userId,
    context.admin,
    context.workspaceId,
    input.objectTypeId,
    null,
    preferredWorkspaceId
  )
  const type = await findWorkspaceObjectType(context.admin, context.workspaceId, typeId)
  const fields = customFieldsFromInput(input, type?.attributes ?? [])
  if (type) assertRequiredAttributes(type.attributes, fields)
  const { data, error } = await context.admin
    .from('objects')
    .insert({
      object_type_id: typeId,
      workspace_id: context.workspaceId,
      name,
      status: 'active',
      custom_fields: fields,
      is_deleted: false,
      created_by: userId,
      updated_by: userId,
    })
    .select(OBJECT_COLUMNS)
    .single()

  if (error || !data) {
    console.error('Failed to create asset:', error?.message)
    throw new AssetsHttpError('Could not create asset.', 500)
  }

  return mapObjectToAsset(data as ObjectRow, userId)
}

export async function updateWorkspaceAsset(
  env: Env,
  userId: string,
  assetId: string,
  input: CreateAssetInput,
  preferredWorkspaceId?: string | null
): Promise<Asset> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) {
    throw new AssetsHttpError('No workspace found for this account.', 400)
  }

  const existing = await getWorkspaceAsset(env, userId, assetId, preferredWorkspaceId)
  if (!existing) {
    throw new AssetsHttpError('Asset not found', 404)
  }

  const name = input.name.trim()
  if (!name) {
    throw new AssetsHttpError('Name is required.', 400)
  }

  const nextTypeId = input.objectTypeId
    ? await resolveObjectTypeId(
        env,
        userId,
        context.admin,
        context.workspaceId,
        input.objectTypeId,
        existing.object_type_id,
        preferredWorkspaceId
      )
    : existing.object_type_id
  const type = await findWorkspaceObjectType(context.admin, context.workspaceId, nextTypeId)
  const fields = customFieldsFromInput(input, type?.attributes ?? [], existing.custom_fields)
  if (type) assertRequiredAttributes(type.attributes, fields)

  const { data, error } = await context.admin
    .from('objects')
    .update({
      name,
      object_type_id: nextTypeId,
      custom_fields: fields,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('object_id', assetId)
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)
    .select(OBJECT_COLUMNS)
    .single()

  if (error || !data) {
    console.error('Failed to update asset:', error?.message)
    throw new AssetsHttpError('Could not update asset.', 500)
  }

  return mapObjectToAsset(data as ObjectRow, userId)
}

export type SheetRowMatch = {
  id: string
  objectTypeId: string
  customFields?: Record<string, unknown> | null
}

/** One workspace and type lookup, then one write per row inside `run`. */
export async function withSheetWriteContext(
  env: Env,
  userId: string,
  workspaceId: string,
  run: (
    write: (input: CreateAssetInput, match: SheetRowMatch | null) => Promise<{ id: string; name: string; sku: string | null }>
  ) => Promise<void>
): Promise<void> {
  const admin = requireAdmin(env)
  const resolvedWorkspaceId = await resolvePreferredWorkspaceId(admin, userId, workspaceId)
  if (!resolvedWorkspaceId) {
    throw new AssetsHttpError('No workspace found for this account.', 400)
  }
  const types = await listWorkspaceObjectTypes(env, userId, resolvedWorkspaceId)
  const fallbackTypeId = defaultObjectTypeId(types)
  if (!fallbackTypeId) throw new AssetsHttpError('No object types available.', 400)

  const write = async (input: CreateAssetInput, match: SheetRowMatch | null) => {
    const name = input.name.trim()
    if (!name) throw new AssetsHttpError('Name is required.', 400)
    const typeId = match?.objectTypeId || fallbackTypeId
    const type = types.find((item) => item.id === typeId) ?? types.find((item) => item.id === fallbackTypeId)
    const fields = customFieldsFromInput(input, type?.attributes ?? [], match?.customFields)
    if (type) assertRequiredAttributes(type.attributes, fields)

    if (!match) {
      const { data, error } = await admin
        .from('objects')
        .insert({
          object_type_id: type?.id ?? fallbackTypeId,
          workspace_id: resolvedWorkspaceId,
          name,
          status: 'active',
          custom_fields: fields,
          is_deleted: false,
          created_by: userId,
          updated_by: userId,
        })
        .select('object_id')
        .single()
      if (error || !data) {
        console.error('Failed to create asset:', error?.message)
        throw new AssetsHttpError('Could not create asset.', 500)
      }
      return { id: data.object_id as string, name, sku: input.sku ?? null }
    }

    const { error } = await admin
      .from('objects')
      .update({
        name,
        object_type_id: type?.id ?? typeId,
        custom_fields: fields,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      })
      .eq('object_id', match.id)
      .eq('workspace_id', resolvedWorkspaceId)
      .eq('is_deleted', false)
    if (error) {
      console.error('Failed to update asset:', error.message)
      throw new AssetsHttpError('Could not update asset.', 500)
    }
    const previousSku = match.customFields?.sku
    return {
      id: match.id,
      name,
      sku: input.sku ?? (typeof previousSku === 'string' ? previousSku : null),
    }
  }

  await run(write)
}

/**
 * Archive relationship rules (SCRUM-40):
 * - Soft-archive the object (`is_deleted` / `deleted_at` / `status: inactive`) so it
 *   disappears from default list/get (active-only filters).
 * - Remove `object_relations` rows involving the asset (no soft-flag on relations;
 *   objects themselves are not hard-deleted).
 * - SET NULL on `service_requests.related_asset_object_id` and legacy `related_*_object_id`
 *   pointing at the asset.
 * - Leave `stock_transactions` intact for audit history.
 */
async function unlinkRelatedRecords(
  admin: SupabaseClient,
  workspaceId: string,
  assetId: string
): Promise<void> {
  const { error: relationsError } = await admin
    .from('object_relations')
    .delete()
    .or(`from_object_id.eq.${assetId},to_object_id.eq.${assetId}`)

  if (relationsError) {
    console.error('Failed to unlink object_relations on archive:', relationsError.message)
  }

  const relatedColumns = [
    'related_asset_object_id',
    'related_item_object_id',
    'related_equipment_object_id',
    'related_vendor_object_id',
  ] as const

  for (const column of relatedColumns) {
    const { error } = await admin
      .from('service_requests')
      .update({ [column]: null })
      .eq('workspace_id', workspaceId)
      .eq(column, assetId)

    if (error) {
      console.error(`Failed to clear service_requests.${column} on archive:`, error.message)
    }
  }
}

export async function archiveWorkspaceAsset(
  env: Env,
  userId: string,
  assetId: string,
  preferredWorkspaceId?: string | null
): Promise<void> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) {
    throw new AssetsHttpError('No workspace found for this account.', 400)
  }

  const existing = await getWorkspaceAsset(env, userId, assetId, preferredWorkspaceId)
  if (!existing) {
    throw new AssetsHttpError('Asset not found', 404)
  }

  const now = new Date().toISOString()
  const { data, error } = await context.admin
    .from('objects')
    .update({
      is_deleted: true,
      deleted_at: now,
      status: 'inactive',
      updated_by: userId,
      updated_at: now,
    })
    .eq('object_id', assetId)
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', false)
    .select('object_id')
    .single()

  if (error || !data) {
    console.error('Failed to archive asset:', error?.message)
    throw new AssetsHttpError('Could not archive asset.', 500)
  }

  await unlinkRelatedRecords(context.admin, context.workspaceId, assetId)
}

export async function listArchivedWorkspaceAssets(
  env: Env,
  userId: string,
  preferredWorkspaceId?: string | null
): Promise<Asset[]> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) return []

  const { data, error } = await context.admin
    .from('objects')
    .select(OBJECT_COLUMNS)
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', true)
    .order('deleted_at', { ascending: false })

  if (error) {
    console.error('Failed to list archived assets:', error.message)
    throw new AssetsHttpError('Could not load archived assets.', 500)
  }

  return ((data ?? []) as ObjectRow[]).map((row) => mapObjectToAsset(row, userId))
}

export async function permanentlyDeleteWorkspaceAsset(
  env: Env,
  userId: string,
  assetId: string,
  preferredWorkspaceId?: string | null
): Promise<void> {
  const context = await loadWorkspaceContext(env, userId, preferredWorkspaceId)
  if (!context) {
    throw new AssetsHttpError('No workspace found for this account.', 400)
  }

  const { data: existing, error: lookupError } = await context.admin
    .from('objects')
    .select('object_id, is_deleted')
    .eq('object_id', assetId)
    .eq('workspace_id', context.workspaceId)
    .maybeSingle()

  if (lookupError) {
    console.error('Failed to look up asset for permanent delete:', lookupError.message)
    throw new AssetsHttpError('Could not delete asset.', 500)
  }
  if (!existing) {
    throw new AssetsHttpError('Asset not found', 404)
  }
  if (!existing.is_deleted) {
    throw new AssetsHttpError('Archive the asset before permanently deleting it.', 400)
  }

  // Hard delete: FK cascades remove stock_transactions / object_relations.
  const { error } = await context.admin
    .from('objects')
    .delete()
    .eq('object_id', assetId)
    .eq('workspace_id', context.workspaceId)
    .eq('is_deleted', true)

  if (error) {
    console.error('Failed to permanently delete asset:', error.message)
    throw new AssetsHttpError('Could not permanently delete asset.', 500)
  }
}

/** @deprecated Use archiveWorkspaceAsset — soft-delete is archive semantics. */
export async function deleteWorkspaceAsset(
  env: Env,
  userId: string,
  assetId: string,
  preferredWorkspaceId?: string | null
): Promise<void> {
  return archiveWorkspaceAsset(env, userId, assetId, preferredWorkspaceId)
}
