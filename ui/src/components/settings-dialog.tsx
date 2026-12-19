'use client';

import type {ReactNode} from 'react';
import {useState, useRef, useCallback, useEffect} from 'react';
import Link from 'next/link';
import {signOut} from 'firebase/auth';
import {getFirebaseAuth} from '@/lib/firebase';
import {useTheme} from 'next-themes';
import {toast} from 'sonner';
import {useAuth} from '@/hooks/use-auth';
import {useIsMobile} from '@/hooks/use-mobile';
import {useUserMemory} from '@/hooks/use-user-memory';
import {serverClient} from '@/lib/server-client';
import {
  enablePush,
  disablePush,
  getPushCapability,
  getStoredPushToken,
  requestPushPermission,
  PUSH_MESSAGES,
  type PushCapability,
} from '@/lib/firebase-messaging';
import type {DBMemoryEntry} from '@/lib/indexed-db';
import {Avatar, AvatarFallback, AvatarImage} from '@/components/ui/avatar';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {ModelSelector} from './model-selector';
import {MobileModelSelector} from './mobile-model-selector';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Separator} from '@/components/ui/separator';
import {Switch} from '@/components/ui/switch';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import type {Settings, Model} from '@/lib/types';
import {
  AlertCircle,
  Bell,
  Bold,
  Brain,
  ChevronDown,
  Loader2,
  LogOut,
  Monitor,
  Palette,
  Plus,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserCircle2,
  Volume2,
} from 'lucide-react';

interface SettingsDialogProps {
  children?: ReactNode;
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface QuickSettingsPopoverProps {
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  onOpenFullSettings: () => void;
}

function VoiceSettingsCard({
  settings,
  onSettingsChange,
}: {
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <Volume2 className="h-5 w-5" />
          Voice
        </CardTitle>
        <CardDescription>Control speech output and voice selection.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4 rounded-xl border p-4">
          <div className="space-y-1">
            <Label htmlFor="speech-enabled">Enable speech output</Label>
            <p className="text-sm text-muted-foreground">Read assistant replies aloud after each response.</p>
          </div>
          <Switch
            id="speech-enabled"
            checked={settings.enableSpeech}
            onCheckedChange={(checked) => onSettingsChange({...settings, enableSpeech: checked})}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="voice">Voice preset</Label>
          <Select
            value={settings.voice}
            onValueChange={(value: Settings['voice']) =>
              onSettingsChange({...settings, voice: value})
            }
            disabled={!settings.enableSpeech}
          >
            <SelectTrigger id="voice" className="h-11">
              <SelectValue placeholder="Select voice" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="troy">Troy</SelectItem>
              <SelectItem value="diana">Diana</SelectItem>
              <SelectItem value="hannah">Hannah</SelectItem>
              <SelectItem value="autumn">Autumn</SelectItem>
              <SelectItem value="austin">Austin</SelectItem>
              <SelectItem value="daniel">Daniel</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Replies are read aloud with your browser&apos;s built-in voices. A preset is used only if
            your browser has a voice with the same name.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Memory settings card ─────────────────────────────────────────────────────

const CATEGORY_OPTIONS: Array<{value: DBMemoryEntry['category']; label: string}> = [
  {value: 'fact',       label: 'Fact'},
  {value: 'preference', label: 'Preference'},
  {value: 'context',    label: 'Context'},
  {value: 'skill',      label: 'Skill'},
];

const CATEGORY_COLORS: Record<DBMemoryEntry['category'], string> = {
  fact:       'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  preference: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
  context:    'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  skill:      'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
};

function MemorySettingsCard({
  settings,
  onSettingsChange,
  userId,
}: {
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  userId: string | undefined;
}) {
  const {memories, ownerId, scope, loading, saveMemory, toggleMemory, deleteMemory, clearAllMemories} =
    useUserMemory(userId);
  const [newText, setNewText]       = useState('');
  const [newCat, setNewCat]         = useState<DBMemoryEntry['category']>('fact');
  const [adding, setAdding]         = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleAdd = async () => {
    const content = newText.trim();
    if (!content || !ownerId) return;
    setAdding(true);
    await saveMemory({userId: ownerId, content, category: newCat, source: 'user', enabled: true});
    setNewText('');
    setAdding(false);
    inputRef.current?.focus();
  };

  const enabledCount = memories.filter(m => m.enabled).length;

  return (
    <div className="space-y-4">
      {/* Global toggle */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Brain className="h-5 w-5" />
            Memory
          </CardTitle>
          <CardDescription>
            {scope === 'device'
              ? 'Facts SOHAM knows about you on this device. You are not signed in, so they stay in this browser — never uploaded, never tied to an account. Injected into every message; keep entries short to save tokens.'
              : 'Facts SOHAM always knows about you. Injected into every message — keep entries short to save tokens.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 rounded-xl border p-4">
            <div className="space-y-1">
              <Label htmlFor="memory-enabled">Enable memory injection</Label>
              <p className="text-sm text-muted-foreground">
                Shares your saved facts with SOHAM on every message.
                {enabledCount > 0 && (
                  <span className="ml-1 font-medium text-foreground">
                    {enabledCount} entr{enabledCount === 1 ? 'y' : 'ies'} active.
                  </span>
                )}
              </p>
            </div>
            <Switch
              id="memory-enabled"
              checked={settings.memoryEnabled !== false}
              onCheckedChange={(checked) => onSettingsChange({...settings, memoryEnabled: checked})}
            />
          </div>
        </CardContent>
      </Card>

      {/* Add new entry */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add a memory</CardTitle>
          <CardDescription>
            Keep it to one sentence. The AI also adds memories automatically as you chat.
            Entries that name a song or artist also tell SOHAM what &ldquo;play my
            favourite song&rdquo; means — write them like{' '}
            <span className="font-medium text-foreground">favourite song is …</span>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Select
              value={newCat}
              onValueChange={(v) => setNewCat(v as DBMemoryEntry['category'])}
            >
              <SelectTrigger className="h-10 w-36 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CATEGORY_OPTIONS.map(o => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              ref={inputRef}
              placeholder="e.g. Prefers Python over JS · favourite song is Kesariya"
              value={newText}
              maxLength={120}
              onChange={e => setNewText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleAdd(); }}
              className="h-10 flex-1"
            />
            <Button
              size="icon"
              className="h-10 w-10 shrink-0"
              disabled={!newText.trim() || adding || !ownerId}
              onClick={handleAdd}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Entry list */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="text-base">
            Saved memories
            {memories.length > 0 && (
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                ({memories.length})
              </span>
            )}
          </CardTitle>
          {memories.length > 0 && (
            confirmClear ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Clear all?</span>
                <Button size="sm" variant="destructive" className="h-7 text-xs"
                  onClick={async () => { await clearAllMemories(); setConfirmClear(false); }}>
                  Yes, clear
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs"
                  onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground"
                onClick={() => setConfirmClear(true)}>
                Clear all
              </Button>
            )
          )}
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground py-4 text-center">Loading…</p>
          ) : memories.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No memories yet. Add one above or chat — SOHAM will learn as you go.
            </p>
          ) : (
            <ul className="space-y-2">
              {memories.map(m => (
                <li
                  key={m.id}
                  className={`flex items-start gap-3 rounded-lg border p-3 transition-opacity ${
                    m.enabled ? '' : 'opacity-50'
                  }`}
                >
                  {/* enable/disable toggle */}
                  <Switch
                    checked={m.enabled}
                    onCheckedChange={(checked) => toggleMemory(m.id, checked)}
                    className="mt-0.5 shrink-0"
                  />
                  {/* content + badge */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <p className="text-sm break-words leading-snug">{m.content}</p>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${CATEGORY_COLORS[m.category]}`}>
                        {m.category}
                      </span>
                      {m.source === 'ai' && (
                        <Badge variant="outline" className="h-4 text-[10px] px-1.5 py-0">
                          AI
                        </Badge>
                      )}
                    </div>
                  </div>
                  {/* delete */}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => deleteMemory(m.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function NotificationsCard({userId}: {userId: string | undefined}) {
  const [capability, setCapability] = useState<PushCapability | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);

  const refresh = useCallback(async () => {
    setCapability(await getPushCapability());
    setRegistered(userId ? Boolean(await getStoredPushToken(userId)) : false);
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleEnable = async () => {
    if (!userId) return;
    setBusy(true);
    setError(null);

    // The prompt must come from this click. Asking here, before any await,
    // keeps the gesture's activation alive — Safari drops the request if the
    // first thing the handler does is await something.
    const permission = await requestPushPermission();

    if (permission !== 'granted') {
      // Chrome uses "denied" for both Block and two dismissals; the capability
      // check below re-reads the browser's own state rather than guessing.
      await refresh();
      setBusy(false);
      return;
    }

    const outcome = await enablePush(userId, async (token, platform) => {
      await serverClient.registerPushToken({
        userId,
        token,
        platform,
      });
    });

    if (outcome.ok) {
      setRegistered(true);
      setError(null);
      toast.success('Notifications are on', {
        description: 'SOHAM can now reach this device when a task finishes.',
      });
    } else {
      setError(outcome.message);
    }

    await refresh();
    setBusy(false);
  };

  const handleDisable = async () => {
    if (!userId) return;
    setBusy(true);
    setError(null);

    await disablePush(userId, async token => {
      await serverClient.unregisterPushToken({userId, token});
    });

    setRegistered(false);
    await refresh();
    setBusy(false);
    toast.success('Notifications are off', {
      description: 'This device will no longer receive alerts from SOHAM.',
    });
  };

  const granted = capability === 'granted';
  const usable = granted && registered;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Notifications
          </CardTitle>
          <CardDescription>
            Get a browser notification when a long task finishes or SOHAM has something to
            tell you — even when this tab is in the background.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4 rounded-xl border p-4">
            <div className="space-y-1 min-w-0">
              <Label htmlFor="push-enabled">Push notifications on this device</Label>
              <p className="text-sm text-muted-foreground">
                {capability === null
                  ? 'Checking this browser…'
                  : usable
                    ? 'On. This device is registered with SOHAM.'
                    : granted
                      ? 'Allowed by the browser, but this device is not registered yet.'
                      : PUSH_MESSAGES[capability]}
              </p>
            </div>
            {capability === null ? (
              <Loader2 className="h-4 w-4 mt-1 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <Switch
                id="push-enabled"
                // Permission itself cannot be revoked from a switch — only the
                // browser can do that. When it is blocked the switch is off and
                // disabled, so it never looks like SOHAM could turn it back on.
                checked={usable}
                disabled={busy || !userId || capability === 'unsupported' || capability === 'unconfigured'}
                onCheckedChange={checked => {
                  if (checked) void handleEnable();
                  else void handleDisable();
                }}
              />
            )}
          </div>

          {!userId && (
            <p className="text-sm text-muted-foreground">
              Sign in to register this device for notifications.
            </p>
          )}

          {busy && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {granted ? 'Registering this device…' : 'Waiting for your browser…'}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" />
              <p className="text-muted-foreground">{error}</p>
            </div>
          )}

          {capability === 'blocked' && (
            <p className="text-xs text-muted-foreground">
              A notification that has been blocked cannot be re-requested by this page. Use the
              padlock or site-permissions panel in your address bar, allow notifications, then
              reload SOHAM.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" />
            What gets sent
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2">
          <p>
            Notifications carry a short title and a line or two of text. Opening one brings you back
            to the conversation it belongs to.
          </p>
          <p>
            The subscription is tied to this browser, not to your account. Turning notifications off
            here removes it from SOHAM and asks the browser to forget the token.
          </p>
          <p>
            On iPhone and iPad, web push only works after SOHAM is added to the Home Screen. Install
            it from the sidebar first, then enable notifications here.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export function QuickSettingsPopover({
  settings,
  onSettingsChange,
  onOpenFullSettings,
}: QuickSettingsPopoverProps) {
  const {theme, setTheme} = useTheme();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="icon" className="h-9 w-9">
          <SlidersHorizontal className="h-4 w-4" />
          <span className="sr-only">Quick settings</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-4">
        <div className="space-y-1">
          <h3 className="font-semibold">Quick Settings</h3>
          <p className="text-sm text-muted-foreground">Adjust the most-used chat controls without leaving the conversation.</p>
        </div>
        <Separator />

        <div className="space-y-2">
          <Label htmlFor="quick-theme">Theme</Label>
          <Select value={theme} onValueChange={setTheme}>
            <SelectTrigger id="quick-theme" className="h-10">
              <SelectValue placeholder="Select theme" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="dark">Dark</SelectItem>
              <SelectItem value="system">System</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="quick-tone">Tone</Label>
          <Select
            value={settings.tone}
            onValueChange={(value: Settings['tone']) =>
              onSettingsChange({...settings, tone: value})
            }
          >
            <SelectTrigger id="quick-tone" className="h-10">
              <SelectValue placeholder="Select tone" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="helpful">Helpful</SelectItem>
              <SelectItem value="formal">Formal</SelectItem>
              <SelectItem value="casual">Casual</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="quick-font-weight">Reply font weight</Label>
          <Select
            value={settings.responseFontWeight ?? 'regular'}
            onValueChange={(value: NonNullable<Settings['responseFontWeight']>) =>
              onSettingsChange({...settings, responseFontWeight: value})
            }
          >
            <SelectTrigger id="quick-font-weight" className="h-10">
              <SelectValue placeholder="Select font weight" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="regular">Regular</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="bold">Bold</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between rounded-xl border p-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Speech output</p>
            <p className="text-xs text-muted-foreground">Enable assistant voice replies.</p>
          </div>
          <Switch
            checked={settings.enableSpeech}
            onCheckedChange={(checked) => onSettingsChange({...settings, enableSpeech: checked})}
          />
        </div>

        <div className="rounded-xl border p-3 text-sm">
          <p className="font-medium">Current model</p>
          <p className="mt-1 text-muted-foreground">
            {settings.model === 'auto' ? 'Auto smart routing' : settings.model}
          </p>
        </div>

        <Button onClick={onOpenFullSettings} className="w-full gap-2">
          <Settings2 className="h-4 w-4" />
          Open Settings
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function SettingsDialog({
  children,
  settings,
  onSettingsChange,
  open,
  onOpenChange,
}: SettingsDialogProps) {
  const {theme, setTheme} = useTheme();
  const isMobile = useIsMobile();
  const {user} = useAuth();
  const [isMobileModelSelectorOpen, setIsMobileModelSelectorOpen] = useState(false);

  const handleSignOut = async () => {
    const auth = getFirebaseAuth();
    if (auth) await signOut(auth);
    onOpenChange?.(false);
  };

  const content = (
    <DialogContent className="sm:max-w-[760px] max-h-[88vh] overflow-y-auto">
      <DialogHeader className="space-y-2">
        <DialogTitle className="text-2xl">Settings</DialogTitle>
        <DialogDescription>
          One place for AI behavior, voice, appearance, and user account controls.
        </DialogDescription>
      </DialogHeader>

      <Tabs defaultValue="ai" className="w-full">
        {/* Six tabs need ~494px of labels. A 360px phone gives this strip about
            320px, and the triggers are whitespace-nowrap, so a single row would
            bleed past the dialog edge rather than wrap. Below sm they sit 3 x 2;
            from sm up there is room for one row. */}
        <TabsList className="grid h-auto w-full grid-cols-3 gap-1 sm:h-10 sm:grid-cols-6 sm:gap-0">
          <TabsTrigger value="ai" className="gap-1.5">
            <Sparkles className="h-4 w-4" />
            AI
          </TabsTrigger>
          <TabsTrigger value="voice" className="gap-1.5">
            <Volume2 className="h-4 w-4" />
            Voice
          </TabsTrigger>
          <TabsTrigger value="appearance" className="gap-1.5">
            <Palette className="h-4 w-4" />
            Look
          </TabsTrigger>
          <TabsTrigger value="memory" className="gap-1.5">
            <Brain className="h-4 w-4" />
            Memory
          </TabsTrigger>
          <TabsTrigger value="notifications" className="gap-1.5">
            <Bell className="h-4 w-4" />
            Alerts
          </TabsTrigger>
          <TabsTrigger value="account" className="gap-1.5">
            <UserCircle2 className="h-4 w-4" />
            Account
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ai" className="mt-5 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Model selection</CardTitle>
              <CardDescription>Choose a model manually or stay on auto-routing.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {isMobile ? (
                <>
                  <Button
                    variant="outline"
                    className="w-full justify-between h-11"
                    onClick={() => setIsMobileModelSelectorOpen(true)}
                  >
                    <span className="truncate">
                      {settings.model === 'auto' ? 'Auto (Smart Routing)' : settings.model}
                    </span>
                    <ChevronDown className="h-4 w-4 ml-2 shrink-0" />
                  </Button>
                  <MobileModelSelector
                    value={settings.model}
                    onValueChange={(value) =>
                      onSettingsChange({...settings, model: value as 'auto' | Model})
                    }
                    isOpen={isMobileModelSelectorOpen}
                    onClose={() => setIsMobileModelSelectorOpen(false)}
                  />
                </>
              ) : (
                <ModelSelector
                  value={settings.model}
                  onValueChange={(value: 'auto' | Model) =>
                    onSettingsChange({...settings, model: value})
                  }
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Response behavior</CardTitle>
              <CardDescription>Shape how SOHAM responds to your questions.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="tone">Tone</Label>
                <Select
                  value={settings.tone}
                  onValueChange={(value: Settings['tone']) =>
                    onSettingsChange({...settings, tone: value})
                  }
                >
                  <SelectTrigger id="tone" className="h-11">
                    <SelectValue placeholder="Select tone" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="helpful">Helpful</SelectItem>
                    <SelectItem value="formal">Formal</SelectItem>
                    <SelectItem value="casual">Casual</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="technical-level">Technical level</Label>
                <Select
                  value={settings.technicalLevel}
                  onValueChange={(value: Settings['technicalLevel']) =>
                    onSettingsChange({...settings, technicalLevel: value})
                  }
                >
                  <SelectTrigger id="technical-level" className="h-11">
                    <SelectValue placeholder="Select level" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="beginner">Beginner</SelectItem>
                    <SelectItem value="intermediate">Intermediate</SelectItem>
                    <SelectItem value="expert">Expert</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="voice" className="mt-5">
          <VoiceSettingsCard settings={settings} onSettingsChange={onSettingsChange} />
        </TabsContent>

        <TabsContent value="appearance" className="mt-5 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Monitor className="h-5 w-5" />
                Theme
              </CardTitle>
              <CardDescription>Choose the color mode that fits your device and workspace.</CardDescription>
            </CardHeader>
            <CardContent>
              <Select value={theme} onValueChange={setTheme}>
                <SelectTrigger id="theme" className="h-11">
                  <SelectValue placeholder="Select theme" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                  <SelectItem value="system">System</SelectItem>
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Bold className="h-5 w-5" />
                Chat Typography
              </CardTitle>
              <CardDescription>Adjust assistant reply weight for easier reading.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Label htmlFor="response-font-weight">Reply font weight</Label>
              <Select
                value={settings.responseFontWeight ?? 'regular'}
                onValueChange={(value: NonNullable<Settings['responseFontWeight']>) =>
                  onSettingsChange({...settings, responseFontWeight: value})
                }
              >
                <SelectTrigger id="response-font-weight" className="h-11">
                  <SelectValue placeholder="Select font weight" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="regular">Regular</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="bold">Bold</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Applies to assistant replies in chat, including markdown text.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="memory" className="mt-5">
          <MemorySettingsCard
            settings={settings}
            onSettingsChange={onSettingsChange}
            userId={user?.uid}
          />
        </TabsContent>

        <TabsContent value="notifications" className="mt-5">
          <NotificationsCard userId={user?.uid} />
        </TabsContent>

        <TabsContent value="account" className="mt-5 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">User profile</CardTitle>
              <CardDescription>Manage your session and account-related actions.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {user ? (
                <div className="flex items-center gap-3 rounded-2xl border p-4">
                  <Avatar className="h-12 w-12">
                    <AvatarImage src={user.photoURL ?? ''} alt={user.displayName ?? 'User'} />
                    <AvatarFallback>{user.displayName?.charAt(0) ?? 'U'}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <p className="truncate font-medium">{user.displayName || 'SOHAM User'}</p>
                    <p className="truncate text-sm text-muted-foreground">{user.email}</p>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Sign in to access account actions.</p>
              )}

              <div className="grid gap-3 md:grid-cols-2">
                <Link href="/account" className="w-full">
                  <Button variant="outline" className="w-full">Open Account Page</Button>
                </Link>
                <Link href="/account" className="w-full">
                  <Button variant="outline" className="w-full">Open Advanced Settings</Button>
                </Link>
                <Link href="/privacy" className="w-full" target="_blank" rel="noopener noreferrer">
                  <Button variant="outline" className="w-full">Privacy Policy</Button>
                </Link>
                <a href="mailto:codeex@email.com" className="w-full">
                  <Button variant="outline" className="w-full">Contact Support</Button>
                </a>
              </div>

              {user && (
                <Button variant="destructive" className="w-full gap-2" onClick={handleSignOut}>
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </Button>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </DialogContent>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {children ? <DialogTrigger asChild>{children}</DialogTrigger> : null}
      {content}
    </Dialog>
  );
}
