import type { Env } from '../types'

export const GEMINI_MODEL = 'gemini-3.8-flash'

const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`
const GEMINI_TIMEOUT_MS = 12_000

export type GeminiSchema = Record<string, unknown>

export function geminiConfigured(env: { GEMINI_API_KEY?: string }): boolean {
  const key = env.GEMINI_API_KEY?.trim()
  if (!key) return false
  if (key.startsWith('your-') || key === 'replace-me') return false
  return true
}

export function parseGeminiJsonText(text: string): unknown | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown
    } catch {
      return null
    }
  }
}

function candidateText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const candidates = (payload as { candidates?: unknown }).candidates
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== 'object') return ''
  const parts = (candidates[0] as { content?: { parts?: unknown } }).content?.parts
  if (!Array.isArray(parts)) return ''
  return parts
    .map((part) => {
      if (!part || typeof part !== 'object') return ''
      const text = (part as { text?: unknown }).text
      return typeof text === 'string' ? text : ''
    })
    .join('')
}

/** Returns parsed JSON, or null when the key is missing or the call fails. */
export async function generateJson(
  env: Env,
  input: { system: string; user: string; schema: GeminiSchema }
): Promise<unknown | null> {
  if (!geminiConfigured(env)) return null
  const key = env.GEMINI_API_KEY?.trim()
  if (!key) return null

  try {
    const response = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.system }] },
        contents: [{ role: 'user', parts: [{ text: input.user }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024,
          responseMimeType: 'application/json',
          responseSchema: input.schema,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    })
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 240)
      console.error('Gemini request failed:', response.status, detail)
      return null
    }
    const payload: unknown = await response.json()
    return parseGeminiJsonText(candidateText(payload))
  } catch (error) {
    console.error('Gemini request error:', error)
    return null
  }
}
