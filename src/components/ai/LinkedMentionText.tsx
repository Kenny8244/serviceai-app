import { Link } from 'react-router-dom'
import { linkifyMentions, type AiMention } from '@/lib/aiCopy'

export function LinkedMentionText({
  text,
  mentions,
  className,
}: {
  text: string
  mentions?: AiMention[]
  className?: string
}) {
  const spans = linkifyMentions(text, mentions ?? [])
  return (
    <span className={className}>
      {spans.map((span, index) =>
        span.href ? (
          <Link key={`${span.href}-${index}`} to={span.href} className="underline underline-offset-2">
            {span.text}
          </Link>
        ) : (
          <span key={`text-${index}`}>{span.text}</span>
        )
      )}
    </span>
  )
}
