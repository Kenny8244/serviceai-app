import {
  factualAssistantAnswer,
  parseAssistantAnswer,
  type AssistantMessage,
} from '../../../src/lib/aiCopy'
import type { Env, JwtPayload } from '../types'
import { geminiConfigured, generateJson } from './gemini'
import { listMentionedStock } from './stockSignals'
import type { DashboardAiSnapshot } from './workspaceSnapshot'

const answerSchema = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
  },
  required: ['answer'],
}

export async function answerWorkspaceQuestion(
  env: Env,
  user: Pick<JwtPayload, 'userId' | 'workspaceId'>,
  snapshot: DashboardAiSnapshot,
  messages: AssistantMessage[]
): Promise<{ available: boolean; answer: string }> {
  const factual = factualAssistantAnswer({
    lowStock: snapshot.lowStockTotal,
    outOfStock: snapshot.outOfStockTotal,
    openRequests: snapshot.openRequestTotal,
    inProgress: snapshot.inProgressTotal,
    outOfStockNames: snapshot.outOfStock.map((item) => item.name),
  })
  const latest = messages[messages.length - 1]
  if (!geminiConfigured(env) || !latest || latest.role !== 'user') {
    return { available: false, answer: factual }
  }

  let mentionedAssets: Awaited<ReturnType<typeof listMentionedStock>> = []
  try {
    mentionedAssets = await listMentionedStock(env, user.userId, user.workspaceId, latest.content)
  } catch (error) {
    console.error('Mentioned stock lookup failed:', error)
  }
  const conversation = messages.map((message) => `${message.role}: ${message.content}`).join('\n')
  const raw = await generateJson(env, {
    system: [
      'Answer like a coworker giving a short update, in the same language as the latest user message.',
      'Use only the snapshot. Do not invent counts, names, SKUs, places, suppliers, or causes.',
      'assetTotal is every item. inventoryValue is the stock value, already formatted.',
      'When quantity is 0, name the items in a sentence such as "You don\'t have Vanilla Syrup or Paper Napkins." Do not say "out of stock" or "out-of-stock items".',
      'Say a product is missing only when its quantity is 0. A null quantity means the item is not stocked by count. A request title is not the product\'s stock.',
      'If a total is 0, say that in words and do not mention the number zero.',
      'For each low-stock item, say the name, how many are left, and its minQuantity in one sentence. Do not present them as a labeled count of names.',
      'mentionedAssets are products named in the question, including ones that are not low or missing. If that list is empty, do not describe other healthy products.',
      'If you mention how many items or requests, use assetTotal, lowStockTotal, outOfStockTotal, openRequestTotal, and inProgressTotal.',
      'Do not add items with quantity 0 into the low-stock count, or in-progress requests into the open count.',
      'Lists are samples. If a total is larger than its list, say there are more and do not invent the missing names.',
      'If the question is not about stock or these requests, say you only know those.',
    ].join(' '),
    user: `Snapshot:\n${JSON.stringify({ ...snapshot, mentionedAssets })}\n\nConversation:\n${conversation}`,
    schema: answerSchema,
  })
  const answer = parseAssistantAnswer(raw)
  if (!answer) return { available: false, answer: factual }
  return { available: true, answer }
}
