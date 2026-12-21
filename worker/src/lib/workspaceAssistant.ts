import {
  factualAssistantAnswer,
  parseAssistantAnswer,
  parseAssistantProposal,
  pickSuggestAssets,
  SERVICE_REQUEST_CATEGORIES,
  SERVICE_REQUEST_PRIORITIES,
  type AiMention,
  type AssistantMessage,
  type AssistantRequestProposal,
  type SuggestAssetCandidate,
} from '../../../src/lib/aiCopy'
import type { Env, JwtPayload } from '../types'
import { listWorkspaceAssets } from './assets'
import { geminiConfigured, generateJson } from './gemini'
import { listMentionedStock, type MentionedStock } from './stockSignals'
import { mentionsInSnapshotText, type DashboardAiSnapshot } from './workspaceSnapshot'

const answerSchema = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    createRequest: {
      type: 'OBJECT',
      nullable: true,
      properties: {
        title: { type: 'STRING' },
        description: { type: 'STRING' },
        category: { type: 'STRING', enum: [...SERVICE_REQUEST_CATEGORIES] },
        priority: { type: 'STRING', enum: [...SERVICE_REQUEST_PRIORITIES] },
        assetId: { type: 'STRING' },
      },
      required: ['title', 'description', 'category', 'priority', 'assetId'],
    },
  },
  required: ['answer'],
}

export type AssistantReplyReason = 'not_configured' | 'model_error'

export type AssistantReply = {
  available: boolean
  /** Why the AI could not answer. Only set when available is false. */
  reason?: AssistantReplyReason
  answer: string
  mentions: AiMention[]
  /** A drafted request for the person to confirm. Nothing is created by the assistant itself. */
  proposal?: AssistantRequestProposal
}

export async function answerWorkspaceQuestion(
  env: Env,
  user: Pick<JwtPayload, 'userId' | 'workspaceId'>,
  snapshot: DashboardAiSnapshot,
  messages: AssistantMessage[]
): Promise<AssistantReply> {
  const factual = factualAssistantAnswer({
    lowStock: snapshot.lowStockTotal,
    outOfStock: snapshot.outOfStockTotal,
    openRequests: snapshot.openRequestTotal,
    inProgress: snapshot.inProgressTotal,
    recentActivity: snapshot.recentActivityTotal,
    outOfStockNames: snapshot.outOfStock.map((item) => item.name),
  })
  const reply = (
    available: boolean,
    answer: string,
    mentionedAssets: MentionedStock[] = [],
    extra: { reason?: AssistantReplyReason; proposal?: AssistantRequestProposal } = {}
  ): AssistantReply => ({
    available,
    ...(extra.reason ? { reason: extra.reason } : {}),
    answer,
    mentions: mentionsInSnapshotText(answer, snapshot, mentionedAssets),
    ...(extra.proposal ? { proposal: extra.proposal } : {}),
  })
  const latest = messages[messages.length - 1]
  if (!geminiConfigured(env)) return reply(false, factual, [], { reason: 'not_configured' })
  if (!latest || latest.role !== 'user') return reply(false, factual, [], { reason: 'model_error' })

  let mentionedAssets: Awaited<ReturnType<typeof listMentionedStock>> = []
  try {
    mentionedAssets = await listMentionedStock(env, user.userId, user.workspaceId, latest.content)
  } catch (error) {
    console.error('Mentioned stock lookup failed:', error)
  }
  let candidates: SuggestAssetCandidate[] = []
  try {
    const assets = await listWorkspaceAssets(env, user.userId, user.workspaceId)
    candidates = pickSuggestAssets(
      assets.map((asset) => ({ id: asset.id, name: asset.name, sku: asset.sku })),
      latest.content
    )
  } catch (error) {
    console.error('Assistant asset list failed:', error)
  }
  const catalog = candidates.length
    ? candidates.map((candidate) => [candidate.id, candidate.name, candidate.sku].filter(Boolean).join('\t')).join('\n')
    : '(none)'
  const conversation = messages.map((message) => `${message.role}: ${message.content}`).join('\n')
  const raw = await generateJson(env, {
    system: [
      'Answer like a coworker giving a short update, in the same language as the latest user message.',
      'Use only the snapshot. Do not invent counts, names, SKUs, places, suppliers, or causes.',
      'assetTotal is every item. inventoryValue is the stock value, already formatted.',
      'When quantity is 0, name the items in a sentence such as "You don\'t have Vanilla Syrup or Paper Napkins." Do not say "out of stock" or "out-of-stock items".',
      'Say a product is missing only when its quantity is 0. A null quantity means the item is not stocked by count. A request title is not the product\'s stock.',
      'If a total is 0, say that in words and do not mention the number zero.',
      'A null total means that figure could not be checked. Say it could not be checked, and do not treat it as zero.',
      'recentActivity lists request events from the last 24 hours: created, status changed, or priority changed. recentActivityTotal is the full count. These are not stock changes.',
      'For each low-stock item, say the name, how many are left, and its minQuantity in one sentence. Do not present them as a labeled count of names.',
      'mentionedAssets are products named in the question, including ones that are not low or missing. If that list is empty, do not describe other healthy products.',
      'If you mention how many items or requests, use assetTotal, lowStockTotal, outOfStockTotal, openRequestTotal, inProgressTotal, and recentActivityTotal.',
      'Do not add items with quantity 0 into the low-stock count, or in-progress requests into the open count.',
      'Lists are samples. If a total is larger than its list, say there are more and do not invent the missing names.',
      'You cannot change anything yourself, so never say you created, added, updated, or sent something.',
      'If the person clearly asks you to create or log a service request, fill createRequest with a draft: a title under 80 characters, a description built only from what they said, a category, a priority, and assetId copied from the Products list when they named one of those products (otherwise an empty string). Then make answer one short sentence saying the draft is ready for them to review and confirm.',
      'Leave createRequest null for every other message, including questions about requests.',
      'If asked to do anything else that changes data, such as adding or editing items or contacting a vendor, say you cannot do that yet, and say what you can do: answer questions about stock and requests, and draft a service request for them to confirm.',
      'If the question is not about stock or these requests, say you only know those.',
    ].join(' '),
    user: `Snapshot:\n${JSON.stringify({ ...snapshot, mentionedAssets })}\n\nProducts (id, name, sku):\n${catalog}\n\nConversation:\n${conversation}`,
    schema: answerSchema,
  })
  const answer = parseAssistantAnswer(raw)
  if (!answer) return reply(false, factual, mentionedAssets, { reason: 'model_error' })
  const proposal = parseAssistantProposal(raw, candidates)
  return reply(true, answer, mentionedAssets, proposal ? { proposal } : {})
}
