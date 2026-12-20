import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ArrowRight, CheckCircle2, Circle, X } from 'lucide-react'
import type { DashboardStat } from '@/services/api'

const DISMISS_KEY = 'serviceai_getStartedDismissed'
const AI_HUB_KEY = 'serviceai_getStartedAiHubVisited'

const TOTAL_ITEM_LABELS = new Set([
  'Products / Assets',
  'Ingredients / Inventory',
  'Active Listings',
  'Managed Assets',
])

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeFlag(key: string) {
  try {
    localStorage.setItem(key, '1')
  } catch {
    /* storage can be unavailable; the card simply shows again next visit */
  }
}

function statNumber(stats: DashboardStat[], matches: (label: string) => boolean): number {
  const stat = stats.find((s) => matches(s.label))
  if (!stat) return 0
  const n = Number.parseInt(stat.value.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) ? n : 0
}

interface GetStartedChecklistProps {
  stats: DashboardStat[]
  addItemLabel: string
  serviceRequestLabel: string
}

/**
 * First-run guidance. Shows while the workspace has no items yet, and
 * disappears on its own once data exists (or when the user hides it).
 */
export function GetStartedChecklist({ stats, addItemLabel, serviceRequestLabel }: GetStartedChecklistProps) {
  const navigate = useNavigate()
  const [dismissed, setDismissed] = useState(() => readFlag(DISMISS_KEY))
  const [aiHubVisited, setAiHubVisited] = useState(() => readFlag(AI_HUB_KEY))

  const itemCount = statNumber(stats, (label) => TOTAL_ITEM_LABELS.has(label))
  const openRequests = statNumber(stats, (label) => label === 'Open Service Requests')

  if (dismissed || itemCount > 0) return null

  const scrollToImport = () => {
    document.getElementById('import-data')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const steps = [
    {
      title: 'Bring in your data',
      detail: 'Upload a CSV file or connect a Google Sheet. Everything on this page starts at 0 until you do.',
      done: itemCount > 0,
      actionLabel: 'Import data',
      onAction: scrollToImport,
    },
    {
      title: 'Or add your first item by hand',
      detail: 'Prefer to start small? Add a single item and build from there.',
      done: itemCount > 0,
      actionLabel: addItemLabel,
      onAction: () => navigate('/assets'),
    },
    {
      title: 'Log your first service request',
      detail: 'Report an issue so your team can track it from open to resolved.',
      done: openRequests > 0,
      actionLabel: serviceRequestLabel,
      onAction: () => navigate('/service-requests?create=1'),
    },
    {
      title: 'Take a look at the AI Hub',
      detail: 'See the AI tools that can help automate your work once your data is in.',
      done: aiHubVisited,
      actionLabel: 'Open AI Hub',
      onAction: () => {
        writeFlag(AI_HUB_KEY)
        setAiHubVisited(true)
        navigate('/ai-hub')
      },
    },
  ]

  const completed = steps.filter((s) => s.done).length

  return (
    <Card className="mb-8 border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/20" data-testid="get-started-checklist">
      <CardContent className="p-6">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Get started</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Your workspace is empty, so the numbers below read 0. Follow these steps to set it up
              ({completed} of {steps.length} done).
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Hide the getting started guide"
            onClick={() => {
              writeFlag(DISMISS_KEY)
              setDismissed(true)
            }}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <ol className="space-y-3">
          {steps.map((step, index) => (
            <li
              key={step.title}
              className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/40 p-4"
            >
              <div className="flex items-start gap-3 flex-1 min-w-0">
                {step.done ? (
                  <CheckCircle2 className="h-5 w-5 mt-0.5 shrink-0 text-green-600" aria-label="Done" />
                ) : (
                  <Circle className="h-5 w-5 mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {index + 1}. {step.title}
                  </p>
                  <p className="text-sm text-slate-600 dark:text-slate-400">{step.detail}</p>
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={step.onAction} className="shrink-0">
                {step.actionLabel}
                <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}
