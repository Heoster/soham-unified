'use client';

/**
 * MemoryPanel — everything SOHAM remembers about you, and the switches for it.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 *
 * The memory system already existed: entries are stored in IndexedDB, injected
 * into outgoing prompts when enabled, and extractable by the model. What did not
 * exist was any way to *see* them. That is the worst state for a feature like
 * this — data being collected about a person, used to shape answers, with no
 * view and no delete.
 *
 * Under India's DPDP Act that is not merely poor UX. A Data Principal has a right
 * to access, correct and erase their data (ss.11–12), and a memory store the user
 * cannot inspect is data they cannot exercise those rights over.
 *
 * ── Design decisions ───────────────────────────────────────────────────────
 *
 *   • Add is a single input with a category select, not a form. The whole point
 *     is that it takes five seconds to teach SOHAM something.
 *   • Each entry has an enable switch rather than only a delete button. Turning
 *     one off is reversible; deleting is not, and most people want the first.
 *   • AI-extracted entries are labelled. A fact the model inferred is a
 *     different thing from one the user typed, and conflating them makes the
 *     list feel like it is putting words in the user's mouth.
 *   • "Delete all" is behind a confirm, because it cannot be undone and it sits
 *     next to a switch people are used to toggling casually.
 */

import { useMemo, useState } from 'react';
import { Brain, Loader2, Plus, Sparkles, Trash2, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useUserMemory } from '@/hooks/use-user-memory';
import type { DBMemoryEntry } from '@/lib/indexed-db';
import { cn } from '@/lib/utils';

const CATEGORIES: Array<{ value: DBMemoryEntry['category']; label: string; hint: string }> = [
  { value: 'preference', label: 'Preference', hint: 'How you like answers: short, formal, in Hindi' },
  { value: 'fact', label: 'Fact', hint: 'Something true about you: your course, your city' },
  { value: 'context', label: 'Context', hint: 'What you are working on right now' },
  { value: 'skill', label: 'Skill', hint: 'What you already know, so it is not explained' },
];

const MAX_CONTENT = 120;

interface MemoryPanelProps {
  userId: string | undefined;
  /** Whether memory injection is on. Mirrored into the user's settings. */
  memoryEnabled: boolean;
  onMemoryEnabledChange: (enabled: boolean) => void;
}

export function MemoryPanel({ userId, memoryEnabled, onMemoryEnabledChange }: MemoryPanelProps) {
  const { memories, ownerId, scope, loading, saveMemory, toggleMemory, deleteMemory, clearAllMemories } =
    useUserMemory(userId);

  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState<DBMemoryEntry['category']>('fact');
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const enabledCount = useMemo(() => memories.filter(memory => memory.enabled).length, [memories]);
  const activeCategory = CATEGORIES.find(entry => entry.value === category);

  const add = async () => {
    const content = draft.trim();
    if (!content || !ownerId || saving) return;
    setSaving(true);
    try {
      await saveMemory({ userId: ownerId, content, category, source: 'user', enabled: true });
      setDraft('');
    } finally {
      setSaving(false);
    }
  };

  /*
   * No sign-in wall. A visitor the backend cannot verify still gets memory — it
   * just lives on this device (`lib/device-memory.ts`), and this panel is where
   * they can read, edit and delete it. What must not happen is the panel looking
   * identical in both cases: "remembered" means something different when it is
   * tied to an account, so the description says which.
   */
  const deviceScope = scope === 'device';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Brain className="h-5 w-5" aria-hidden="true" />
          Memory
          {deviceScope && (
            <Badge variant="outline" className="ml-1 rounded-full text-[11px]">
              this device
            </Badge>
          )}
          {memories.length > 0 && (
            <Badge variant="secondary" className="ml-1 rounded-full text-[11px]">
              {enabledCount} of {memories.length} on
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          {deviceScope
            ? 'Facts SOHAM carries between chats on this device. You are not signed in, so they are stored in this browser only — never uploaded, never linked to an account.'
            : 'Facts SOHAM carries between chats. Stored in this browser only — never synced, never used for ads.'}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* ── Master switch ── */}
        <div className="flex items-start justify-between gap-4 rounded-xl border p-3">
          <div className="min-w-0 space-y-0.5">
            <Label htmlFor="memory-master" className="text-sm font-medium">
              Use memory in replies
            </Label>
            <p className="text-xs leading-5 text-muted-foreground">
              When off, nothing here is sent with your messages. The entries are kept, not deleted.
            </p>
          </div>
          <Switch
            id="memory-master"
            checked={memoryEnabled}
            onCheckedChange={onMemoryEnabledChange}
            className="mt-0.5 shrink-0"
          />
        </div>

        {/* ── Add ── */}
        <div className={cn('space-y-2', !memoryEnabled && 'opacity-60')}>
          <Label htmlFor="memory-draft">Teach SOHAM something</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="memory-draft"
              value={draft}
              onChange={event => setDraft(event.target.value.slice(0, MAX_CONTENT))}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void add();
                }
              }}
              placeholder="I am in Class 12, PCM stream"
              maxLength={MAX_CONTENT}
              className="h-11 flex-1"
              aria-describedby="memory-draft-hint"
            />
            <Select value={category} onValueChange={value => setCategory(value as DBMemoryEntry['category'])}>
              <SelectTrigger className="h-11 sm:w-[150px]" aria-label="Memory category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CATEGORIES.map(entry => (
                  <SelectItem key={entry.value} value={entry.value}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              onClick={() => void add()}
              disabled={!draft.trim() || saving}
              className="h-11 gap-1.5"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Add
            </Button>
          </div>
          <p id="memory-draft-hint" className="text-xs text-muted-foreground">
            {activeCategory?.hint} · {MAX_CONTENT - draft.length} characters left
          </p>
        </div>

        {/* ── List ── */}
        <div className="space-y-2">
          {loading ? (
            <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Loading memories…
            </p>
          ) : memories.length === 0 ? (
            <div className="rounded-xl border border-dashed p-5 text-center">
              <p className="text-sm font-medium">Nothing remembered yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Add something above, or let SOHAM pick facts up as you chat.
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-xl border">
              {memories.map(memory => (
                <li key={memory.id} className="flex items-start gap-3 p-3">
                  <span
                    className="mt-0.5 shrink-0 text-muted-foreground"
                    title={memory.source === 'ai' ? 'SOHAM inferred this' : 'You added this'}
                  >
                    {memory.source === 'ai' ? (
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <User className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span className="sr-only">
                      {memory.source === 'ai' ? 'Inferred by SOHAM' : 'Added by you'}
                    </span>
                  </span>

                  <div className="min-w-0 flex-1">
                    <p className={cn('text-sm leading-5', !memory.enabled && 'text-muted-foreground line-through')}>
                      {memory.content}
                    </p>
                    <p className="mt-0.5 text-[11px] capitalize text-muted-foreground">{memory.category}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      checked={memory.enabled}
                      onCheckedChange={checked => void toggleMemory(memory.id, checked)}
                      aria-label={`${memory.enabled ? 'Disable' : 'Enable'} memory: ${memory.content}`}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => void deleteMemory(memory.id)}
                      aria-label={`Delete memory: ${memory.content}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* ── Clear all ── */}
        {memories.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3">
            <p className="text-xs leading-5 text-muted-foreground">
              {confirmClear
                ? `Delete all ${memories.length} memories? This cannot be undone.`
                : 'Remove everything SOHAM has remembered.'}
            </p>
            {confirmClear ? (
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    void clearAllMemories();
                    setConfirmClear(false);
                  }}
                >
                  Delete all
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" className="gap-1.5 text-destructive" onClick={() => setConfirmClear(true)}>
                <Trash2 className="h-3.5 w-3.5" />
                Delete all
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
