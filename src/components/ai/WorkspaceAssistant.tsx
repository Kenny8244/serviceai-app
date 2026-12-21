import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Loader2, Send, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { AiMention, AssistantRequestProposal } from '@/lib/aiCopy'
import { LinkedMentionText } from '@/components/ai/LinkedMentionText'
import { toUserMessage } from '@/lib/userFacingError'
import { apiService } from '@/services/api'

type ProposalState =
  | { status: 'pending' }
  | { status: 'creating' }
  | { status: 'created'; requestId: string }
  | { status: 'dismissed' }
  | { status: 'failed'; message: string }

type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
  mentions?: AiMention[]
  /** Shown when the AI was down and the reply is only a basic summary. */
  notice?: string
  proposal?: AssistantRequestProposal
  proposalState?: ProposalState
}

const UNAVAILABLE_NOTICE =
  'The AI assistant is unavailable right now, so this is only a basic summary and did not use your question.'

const SUGGESTIONS = ['What are we missing?', 'Which requests are in progress?']

const WAITING_LABELS = ['Checking stock', 'Reading open requests', 'Writing an answer']

export function WorkspaceAssistant() {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const openPanel = () => setOpen(true)
    window.addEventListener('openWorkspaceAssistant', openPanel)
    return () => window.removeEventListener('openWorkspaceAssistant', openPanel)
  }, [])

  useEffect(() => {
    const node = scrollerRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }, [messages, sending, error])

  const close = () => {
    setOpen(false)
    setMessages([])
    setDraft('')
    setError(null)
  }

  const ask = async (text: string) => {
    const content = text.trim()
    if (!content || sending) return
    const next = [...messages, { role: 'user' as const, content }]
    setMessages(next)
    setDraft('')
    setError(null)
    setSending(true)
    try {
      const result = await apiService.queryAIAssistant(next)
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          content: result.answer,
          mentions: result.mentions,
          ...(result.available ? {} : { notice: UNAVAILABLE_NOTICE }),
          ...(result.proposal ? { proposal: result.proposal, proposalState: { status: 'pending' as const } } : {}),
        },
      ])
    } catch (err) {
      setError(toUserMessage(err))
    } finally {
      setSending(false)
    }
  }

  const setProposalState = (index: number, proposalState: ProposalState) =>
    setMessages((current) => current.map((message, i) => (i === index ? { ...message, proposalState } : message)))

  // The assistant only drafts. The request is created here, after the person clicks Create.
  const createProposed = async (index: number) => {
    const proposal = messages[index]?.proposal
    if (!proposal) return
    setProposalState(index, { status: 'creating' })
    try {
      const { serviceRequest } = await apiService.createServiceRequest({
        title: proposal.title,
        description: proposal.description,
        category: proposal.category,
        priority: proposal.priority,
        relatedAssetId: proposal.relatedAssetId,
      })
      setProposalState(index, { status: 'created', requestId: serviceRequest.id })
    } catch (err) {
      setProposalState(index, { status: 'failed', message: toUserMessage(err) })
    }
  }

  const send = (event: FormEvent) => {
    event.preventDefault()
    void ask(draft)
  }

  if (!open) return null

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(26rem,calc(100vw-1.5rem))] sm:bottom-6 sm:right-6">
      <section
        aria-label="Ask AI"
        className="flex h-[32rem] max-h-[calc(100vh-5rem)] animate-in flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/10 duration-200 fade-in slide-in-from-bottom-3 dark:border-border dark:bg-card dark:shadow-black/40"
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-border">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-purple-600 text-white ${
                sending ? 'animate-pulse motion-reduce:animate-none' : ''
              }`}
            >
              <Sparkles className="h-4 w-4" aria-hidden />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">Ask AI</h2>
              <p className="truncate text-xs text-slate-500 dark:text-muted-foreground">Stock levels and requests</p>
            </div>
          </div>
          <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" aria-label="Close" onClick={close}>
            <X className="h-4 w-4" />
          </Button>
        </header>

        <div ref={scrollerRef} className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
          {messages.length === 0 && !sending ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-500 dark:text-muted-foreground">Ask about stock levels or requests.</p>
              <div className="flex flex-col gap-2">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => void ask(suggestion)}
                    className="rounded-xl border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 dark:border-border dark:text-foreground dark:hover:border-blue-500/40 dark:hover:bg-accent"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((message, index) => (
              <Bubble
                key={`${message.role}-${index}`}
                message={message}
                onCreate={() => void createProposed(index)}
                onDismiss={() => setProposalState(index, { status: 'dismissed' })}
              />
            ))
          )}
          {sending ? <TypingBubble /> : null}
          {error ? (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-destructive dark:bg-red-950/40">{error}</p>
          ) : null}
        </div>

        <form className="flex items-center gap-2 border-t border-slate-200 p-3 dark:border-border" onSubmit={send}>
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Ask about stock or open requests"
            aria-label="Question"
            disabled={sending}
            className="h-10 rounded-xl"
          />
          <Button
            type="submit"
            size="sm"
            aria-label="Send"
            disabled={sending || !draft.trim()}
            className="h-10 w-10 shrink-0 rounded-xl bg-blue-600 p-0 text-white hover:bg-blue-700"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Send className="h-4 w-4" />}
          </Button>
        </form>
      </section>
    </div>
  )
}

function Bubble({
  message,
  onCreate,
  onDismiss,
}: {
  message: ChatMessage
  onCreate: () => void
  onDismiss: () => void
}) {
  const mine = message.role === 'user'
  return (
    <div className={`flex animate-in duration-300 fade-in slide-in-from-bottom-2 ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className="flex max-w-[85%] flex-col gap-2">
        <p
          className={
            mine
              ? 'rounded-2xl rounded-br-md bg-blue-600 px-3 py-2 text-sm leading-relaxed text-white'
              : 'rounded-2xl rounded-bl-md bg-slate-100 px-3 py-2 text-sm leading-relaxed text-slate-800 dark:bg-muted dark:text-foreground'
          }
        >
          {mine ? message.content : <LinkedMentionText text={message.content} mentions={message.mentions} />}
        </p>
        {message.notice ? (
          <p className="px-1 text-xs text-amber-700 dark:text-amber-400">{message.notice}</p>
        ) : null}
        {message.proposal && message.proposalState ? (
          <ProposalCard proposal={message.proposal} state={message.proposalState} onCreate={onCreate} onDismiss={onDismiss} />
        ) : null}
      </div>
    </div>
  )
}

function ProposalCard({
  proposal,
  state,
  onCreate,
  onDismiss,
}: {
  proposal: AssistantRequestProposal
  state: ProposalState
  onCreate: () => void
  onDismiss: () => void
}) {
  if (state.status === 'dismissed') {
    return <p className="px-1 text-xs text-slate-500 dark:text-muted-foreground">Draft dismissed. Nothing was created.</p>
  }
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-border dark:bg-card">
      <p className="font-medium text-slate-900 dark:text-foreground">{proposal.title}</p>
      <p className="text-xs text-slate-500 dark:text-muted-foreground">
        {proposal.category} · {proposal.priority} priority
        {proposal.relatedAssetName ? ` · ${proposal.relatedAssetName}` : ''}
      </p>
      {proposal.description ? (
        <p className="text-xs text-slate-700 dark:text-foreground">{proposal.description}</p>
      ) : null}
      {state.status === 'created' ? (
        <p className="flex items-center gap-1.5 text-xs text-green-700 dark:text-green-400">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
          Request created.{' '}
          <Link to={`/service-requests/${state.requestId}`} className="underline">
            Open it
          </Link>
        </p>
      ) : (
        <>
          {state.status === 'failed' ? <p className="text-xs text-destructive">{state.message}</p> : null}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={onCreate} disabled={state.status === 'creating'}>
              {state.status === 'creating' ? 'Creating…' : 'Create request'}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onDismiss} disabled={state.status === 'creating'}>
              Dismiss
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function TypingBubble() {
  const [step, setStep] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(() => {
      setStep((current) => (current + 1) % WAITING_LABELS.length)
    }, 1600)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div
      className="flex animate-in justify-start duration-300 fade-in slide-in-from-bottom-2"
      role="status"
      aria-live="polite"
      aria-label={`${WAITING_LABELS[step]}…`}
    >
      <div className="w-52 space-y-2.5 rounded-2xl rounded-bl-md bg-slate-100 px-3 py-3 dark:bg-muted">
        <div className="flex items-center gap-2">
          <span className="flex items-end gap-1" aria-hidden>
            {[0, 1, 2].map((dot) => (
              <span
                key={dot}
                className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-500 motion-reduce:animate-none"
                style={{ animationDelay: `${dot * 140}ms` }}
              />
            ))}
          </span>
          <span className="text-xs text-slate-500 dark:text-muted-foreground">{WAITING_LABELS[step]}…</span>
        </div>
        <div className="space-y-1.5" aria-hidden>
          <div className="h-2 w-full animate-pulse rounded-full bg-slate-200 motion-reduce:animate-none dark:bg-slate-600" />
          <div className="h-2 w-2/3 animate-pulse rounded-full bg-slate-200 motion-reduce:animate-none dark:bg-slate-600" />
        </div>
      </div>
    </div>
  )
}
