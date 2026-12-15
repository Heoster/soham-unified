'use client';

/**
 * StarterPrompts — the one set of suggestions on an empty chat.
 *
 * There used to be three of them stacked on the same screen: four hardcoded
 * "capability chips" (Top news today, IPL live score, …), then a seven-tab
 * "Quick suggestions" panel with a hint line and a 4-card grid, then a row of
 * footer links. Three competing ways to say "try one of these", all in a size
 * that fills more than a phone screen — so the greeting was pushed off-screen
 * and the actual message box, the thing the screen exists for, was below the
 * fold.
 *
 * This is one row. Seven topics, one tap to switch, four prompts. Nothing
 * expands, nothing is a card, and the whole block stays under ~120px so the
 * composer sits where the eye already is.
 *
 * The prompts themselves are unchanged and still come from SUGGESTION_GROUPS,
 * which the landing page also uses — the content was never the problem.
 */

import {useState} from 'react';
import {Pencil} from 'lucide-react';
import {SUGGESTION_GROUPS} from '@/lib/quick-suggestions';
import {cn} from '@/lib/utils';

interface StarterPromptsProps {
  /** Sends the prompt right away. */
  onSendMessage: (message: string) => void;
  /** Puts the prompt in the message box so it can be changed first. */
  onEditPrompt?: (message: string) => void;
}

export function StarterPrompts({onSendMessage, onEditPrompt}: StarterPromptsProps) {
  const [groupId, setGroupId] = useState(SUGGESTION_GROUPS[0].id);
  const group = SUGGESTION_GROUPS.find(g => g.id === groupId) ?? SUGGESTION_GROUPS[0];

  return (
    <section aria-label="Try asking" className="w-full">
      {/*
       * The topics WRAP instead of scrolling sideways.
       *
       * This was a single horizontally scrolling row. Seven labels come to about
       * 685px, so on a 360px phone roughly half of it was off-screen — and
       * because the row was centred at `sm`, the overflow spilled both ways.
       * Scrolling cannot undo that: a scroll container has no negative
       * scrollLeft, so everything to the left of the start position was simply
       * unreachable. "Study" is the first and leftmost tab, which is why it was
       * the one that looked cut off.
       *
       * Wrapping costs about one extra line at phone widths and makes every
       * topic visible and tappable at any size. The rows stay centred so the
       * block reads as one group rather than a ragged left-aligned list.
       */}
      <div
        className="flex flex-wrap justify-center gap-1.5 pb-1"
        role="group"
        aria-label="Suggestion topics"
      >
        {SUGGESTION_GROUPS.map(g => {
          const Icon = g.icon;
          const selected = g.id === group.id;
          return (
            <button
              key={g.id}
              type="button"
              aria-pressed={selected}
              onClick={() => setGroupId(g.id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                selected
                  ? 'bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground'
              )}
            >
              <Icon className={cn('h-3.5 w-3.5', selected ? 'text-primary' : '')} aria-hidden="true" />
              {g.label}
            </button>
          );
        })}
      </div>

      {/*
       * The prompts, as four equal text chips rather than cards with a title, a
       * description and a floating pencil. The pencil is kept — it is the only
       * affordance that lets someone adjust a prompt before sending — but it is
       * one tap on the row instead of a badge on every card.
       */}
      <ul className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {group.suggestions.map(suggestion => (
          <li key={suggestion.prompt} className="group relative">
            <button
              type="button"
              onClick={() => onSendMessage(suggestion.prompt)}
              className={cn(
                'flex w-full items-center gap-2 rounded-xl border border-border/70 bg-card/60 py-2 pl-3 text-left transition-colors',
                onEditPrompt ? 'pr-10' : 'pr-3',
                'hover:border-primary/40 hover:bg-card',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
              )}
            >
              <span className="min-w-0 flex-1 truncate text-[13px] leading-tight text-foreground/90">
                {suggestion.prompt}
              </span>
            </button>
            {onEditPrompt && (
              <button
                type="button"
                onClick={() => onEditPrompt(suggestion.prompt)}
                aria-label={`Edit before sending: ${suggestion.title}`}
                title="Edit before sending"
                className={cn(
                  'absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors',
                  'hover:bg-primary/10 hover:text-primary',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                )}
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
