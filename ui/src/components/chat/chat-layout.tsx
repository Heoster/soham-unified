'use client';

/**
 * ChatLayout — the whole chat screen.
 *
 * Layout: a slim, collapsed-by-default sidebar for chat history, and a chat
 * pane that takes the whole screen. The pane is a three-row grid — header,
 * messages, input — sized to 100dvh (100svh on older browsers), so the input
 * bar sits at the bottom of the screen instead of floating in a card, and the
 * phone keyboard does not push it off-screen.
 *
 * Header, left to right: history toggle (and a back arrow once the sidebar is
 * open), the chat title with message count, the model picker, and one overflow
 * menu (settings, rename, export, delete) so the header stays readable on a
 * phone. The header deliberately carries no clock: time in the chrome competes
 * with the content for attention and goes stale the moment it is scrolled past.
 *
 * Where "new chat" lives: the full-width button at the top of the sidebar,
 * and the phone action bar below md. There is deliberately no third one in the
 * header — it crowded the title for a duplicate action.
 *
 * The old Clear and Quick-settings tiles are gone too:
 *   • deleting everything moved into Settings → Data, and the ⋯ menu
 *   • quick settings live in the header (model picker + overflow menu)
 */

import {useState, useRef, useMemo, useEffect, useCallback} from 'react';
import Link from 'next/link';
import {
  SidebarProvider,
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarInset,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {type Settings} from '@/lib/types';
import {ChatPanel} from '@/app/chat/chat-panel';
import {Button} from '@/components/ui/button';
import {
  MessageSquarePlus,
  Settings as SettingsIcon,
  LogOut,
  Trash2,
  Calculator,
  FileText,
  Library,
  Boxes,
  LayoutDashboard,
  Edit2,
  Download,
  User,
  MoreHorizontal,
  Search,
  Sun,
  Moon,
  BookOpen,
} from 'lucide-react';
import {QuickSettingsPopover, SettingsDialog} from '../settings-dialog';
import {DocumentLibrary} from './document-library';
import {SidebarInstallButton} from './sidebar-install-button';
import {useAuth} from '@/hooks/use-auth';
import {getFirebaseAuth} from '@/lib/firebase';
import {signOut} from 'firebase/auth';
import {abortAllForUser} from '@/lib/account-scope';
import {Avatar, AvatarFallback, AvatarImage} from '@/components/ui/avatar';
import {useChatHistory} from '@/hooks/use-chat-history';
import {useLocalStorage} from '@/hooks/use-local-storage';
import {isValidModelId} from '@/lib/settings-storage';
import {SohamLogo} from '@/components/soham-logo';
import {SohamLoader} from '@/components/soham-loader';
import {PROMPT_PARAM, PROMPT_PARAM_MAX_LENGTH} from '@/lib/quick-suggestions';
import {useTheme} from 'next-themes';
import {cn} from '@/lib/utils';

const defaultSettings: Settings = {
  model: 'auto',
  tone: 'helpful',
  technicalLevel: 'intermediate',
  responseFontWeight: 'regular',
  enableSpeech: false,
  voice: 'troy',
};

/**
 * Reads a prompt handed over in the URL (/chat?prompt=...) and removes it
 * from the address bar, so reloading the page doesn't bring it back.
 */
function takePromptFromUrl(): string | null {
  const url = new URL(window.location.href);
  const value = url.searchParams.get(PROMPT_PARAM);
  if (value === null) return null;
  url.searchParams.delete(PROMPT_PARAM);
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return value.trim().slice(0, PROMPT_PARAM_MAX_LENGTH) || null;
}

/** Theme flip, so dark/light is one click from the chat. */
function ThemeToggleButton() {
  const {theme, setTheme} = useTheme();
  const isDark = theme === 'dark';
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-8 w-8 rounded-full"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      <span className="sr-only">Toggle theme</span>
    </Button>
  );
}

/** Chat history list with search; lives in the sidebar. */
function ChatHistoryList({
  chats,
  activeChatId,
  onSelect,
  onRename,
  onExport,
  onDelete,
}: {
  chats: Array<{id: string; title: string}>;
  activeChatId: string;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onExport: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(
    () => chats.filter(chat => chat.title.toLowerCase().includes(query.trim().toLowerCase())),
    [chats, query]
  );

  return (
    <div className="space-y-2">
      {chats.length > 4 && (
        <div className="relative px-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search chats"
            className="h-8 rounded-lg pl-8 text-xs"
            aria-label="Search chats"
          />
        </div>
      )}

      <div className="space-y-0.5">
        {filtered.map(chat => (
          <SidebarMenuItem key={chat.id}>
            <div className="group/item flex w-full items-center rounded-lg transition-colors hover:bg-sidebar-accent/60">
              <SidebarMenuButton
                isActive={chat.id === activeChatId}
                onClick={() => onSelect(chat.id)}
                className="h-11 flex-1 truncate touch-manipulation sm:h-9"
              >
                <span className="truncate text-sm">{chat.title}</span>
              </SidebarMenuButton>
              <div className="hidden items-center gap-0.5 pr-1 group-hover/item:flex">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={event => {
                    event.stopPropagation();
                    onRename(chat.id, chat.title);
                  }}
                  title="Rename chat"
                  className="h-7 w-7"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={event => {
                    event.stopPropagation();
                    onExport(chat.id);
                  }}
                  title="Export chat"
                  className="h-7 w-7"
                >
                  <Download className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={event => {
                    event.stopPropagation();
                    onDelete(chat.id);
                  }}
                  title="Delete chat"
                  className="h-7 w-7 hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </SidebarMenuItem>
        ))}
        {filtered.length === 0 && query && (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">No chats match “{query}”.</p>
        )}
      </div>
    </div>
  );
}

export function ChatLayout() {
  const {user} = useAuth();
  // Phones and tablets get the sidebar closed; a wide screen can spare it.
  // Read once on mount: reading window during render breaks hydration.
  const [defaultSidebarOpen, setDefaultSidebarOpen] = useState(false);
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) setDefaultSidebarOpen(true);
  }, []);
  const {
    chats,
    activeChat,
    activeChatId,
    setActiveChatId,
    isLoaded,
    activeChatMessages,
    createNewChat,
    deleteAllUserChats,
    addMessage,
    updateMessage,
    finalizeMessage,
    deleteChat,
    renameChat,
    exportChat,
  } = useChatHistory();

  // Persist settings to localStorage
  const [storedSettings, setSettings] = useLocalStorage<Settings>(
    user?.uid ? `${user.uid}_settings` : 'guest_settings',
    defaultSettings
  );
  // A saved model can disappear when the model list changes. Fall back to Auto
  // so the picker shows a real option and requests never name a missing model.
  const settings = useMemo<Settings>(
    () =>
      isValidModelId(storedSettings.model)
        ? storedSettings
        : {...storedSettings, model: 'auto'},
    [storedSettings]
  );
  const [isClearHistoryAlertOpen, setIsClearHistoryAlertOpen] = useState(false);

  // ── Prompt handed over from the home page ─────────────────────────────────
  // It goes into the message box of an empty chat (an existing empty chat is
  // reused) and is never sent automatically.
  const [handoffPrompt, setHandoffPrompt] = useState<string | null>(null);
  useEffect(() => {
    const prompt = takePromptFromUrl();
    if (prompt) setHandoffPrompt(prompt);
  }, []);
  useEffect(() => {
    if (handoffPrompt && isLoaded) createNewChat();
  }, [handoffPrompt, isLoaded, createNewChat]);
  const clearHandoffPrompt = useCallback(() => setHandoffPrompt(null), []);
  const handoffDraft =
    handoffPrompt && isLoaded && activeChat && activeChatMessages.length === 0 ? handoffPrompt : null;
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isLibraryOpen, setIsLibraryOpen]   = useState(false);

  // ── Rename dialog state ────────────────────────────────────────────────────
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameChatId, setRenameChatId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);

  // ── Delete single chat dialog state ───────────────────────────────────────
  const [deleteChatDialogOpen, setDeleteChatDialogOpen] = useState(false);
  const [deleteChatId, setDeleteChatId] = useState<string | null>(null);

  // Never throws: an unconfigured deployment simply has no session to close.
  const auth = getFirebaseAuth();

  const handleSignOut = async () => {
    /*
     * Abort first, then sign out.
     *
     * Anything still streaming belongs to the account being closed, and there is
     * no screen left for it to write to. Doing this before `signOut` means the
     * abort happens while the token is still valid, so the backend sees a clean
     * disconnect instead of a burst of 401s.
     */
    abortAllForUser();
    if (auth) await signOut(auth);
  };

  const handleConfirmClearHistory = async () => {
    deleteAllUserChats();
    setIsClearHistoryAlertOpen(false);
  };

  const handleExportChat = useCallback(
    (chatId: string) => {
      const data = exportChat(chatId);
      if (!data) return;
      const blob = new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${(data.chat.title || 'chat').replace(/[^a-z0-9-_]/gi, '_')}-${data.chat.id}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    },
    [exportChat]
  );

  const openRename = useCallback((chatId: string, title: string) => {
    setRenameChatId(chatId);
    setRenameValue(title);
    setRenameDialogOpen(true);
  }, []);

  return (
    <SidebarProvider defaultOpen={defaultSidebarOpen}>
      <Sidebar variant="sidebar" collapsible="offcanvas">
        <SidebarHeader className="space-y-3 border-b p-3">
          <div className="flex items-center gap-2.5">
            <SohamLogo size={30} showDot priority />
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold leading-tight">SOHAM</h1>
              <p className="truncate text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Adaptive AI workspace
              </p>
            </div>
            <div className="ml-auto flex items-center gap-1">
              <ThemeToggleButton />
            </div>
          </div>

          {/* One button. The old Clear and quick-settings tiles that sat next
              to it are gone — clear-all lives in the header's ⋯ menu. */}
          <Button
            className="h-10 w-full justify-start gap-2 font-semibold shadow-sm"
            onClick={createNewChat}
            disabled={!user}
          >
            <MessageSquarePlus className="h-4 w-4" />
            New chat
          </Button>
        </SidebarHeader>

        <SidebarContent className="px-2 py-3">
          <div className="mb-3 space-y-1 border-b pb-3">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Workspace
            </p>
            <SidebarMenuItem>
              <SidebarMenuButton asChild className="h-11 touch-manipulation sm:h-9">
                <Link href="/ai-services" className="gap-3">
                  <Boxes className="h-4 w-4" />
                  <span>AI Services</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              {/*
                * A link, not a dialog.
                *
                * Document chat used to open as a panel over this screen, which
                * made two different jobs share one composer: normal chat, and
                * questions answered from the user's own files. They are now two
                * screens — this one for questions, `/documents` for files —
                * so the entry point leaves the sidebar menu and becomes a
                * route.
                */}
              <SidebarMenuButton
                asChild
                className="h-11 touch-manipulation sm:h-9"
                disabled={!user}
              >
                <Link href="/documents" className="gap-3">
                  <Library className="h-4 w-4" />
                  <span>Chat with docs</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild className="h-11 touch-manipulation sm:h-9">
                <Link href="/visual-math" className="gap-3">
                  <Calculator className="h-4 w-4" />
                  <span>Visual Math Solver</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild className="h-11 touch-manipulation sm:h-9">
                <Link href="/pdf-analyzer" className="gap-3">
                  <FileText className="h-4 w-4" />
                  <span>PDF Analyzer</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild className="h-11 touch-manipulation sm:h-9">
                <Link href="/account" className="gap-3">
                  <User className="h-4 w-4" />
                  <span>Account</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </div>

          <SidebarMenu className="space-y-1">
            <div className="flex items-center justify-between px-3 pb-1">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Chats
              </p>
              <span className="text-[10px] text-muted-foreground">{chats.length}</span>
            </div>
            <ChatHistoryList
              chats={chats}
              activeChatId={activeChatId}
              onSelect={setActiveChatId}
              onRename={openRename}
              onExport={handleExportChat}
              onDelete={chatId => {
                setDeleteChatId(chatId);
                setDeleteChatDialogOpen(true);
              }}
            />
          </SidebarMenu>
        </SidebarContent>

        <SidebarFooter className="space-y-3 border-t p-3">
          <SidebarInstallButton />

          <Button
            variant="outline"
            className="h-11 w-full justify-start gap-2 touch-manipulation sm:h-9"
            onClick={() => setIsSettingsOpen(true)}
          >
            <SettingsIcon className="h-4 w-4" />
            Settings
            <span className="ml-auto text-[10px] text-muted-foreground">Tone · Voice · Model</span>
          </Button>

          {user && (
            <div className="flex items-center gap-2.5 border-t pt-3">
              <Avatar className="h-9 w-9 ring-2 ring-primary/10">
                <AvatarImage src={user.photoURL ?? ''} alt={user.displayName ?? 'User'} />
                <AvatarFallback className="bg-primary/10 font-semibold text-primary">
                  {user.displayName?.charAt(0) ?? 'U'}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{user.displayName}</p>
                <p className="truncate text-[11px] text-muted-foreground">{user.email}</p>
              </div>
              <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 touch-manipulation sm:h-8 sm:w-8" onClick={handleSignOut} title="Sign Out">
                <LogOut className="h-4 w-4" />
                <span className="sr-only">Sign Out</span>
              </Button>
            </div>
          )}

          <div className="flex items-center justify-center gap-1.5 pb-0.5 pt-1">
            <span className="text-[10px] font-medium tracking-wide text-muted-foreground/60">Made in Bharat</span>
            <span className="text-sm" role="img" aria-label="India flag">🇮🇳</span>
          </div>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="chat-viewport flex flex-col overflow-hidden">
        {/* ── Header ── */}
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-1.5 border-b bg-background/90 px-2 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:gap-2 sm:px-4">
          {/* No "New chat" icon here: the sidebar has a full-width New chat
              button, and the phone action bar has its own, so a third one in
              the header only crowded the title. */}
          <SidebarTrigger className="h-11 w-11 touch-manipulation sm:h-8 sm:w-8" />

          <div className="min-w-0 flex-1 px-1">
            <h2 className="truncate text-sm font-semibold leading-tight sm:text-base">
              {activeChat?.title || 'SOHAM'}
            </h2>
            <p className="hidden text-[10px] text-muted-foreground sm:block">
              {activeChatMessages.length > 0
                ? `${activeChatMessages.length} message${activeChatMessages.length === 1 ? '' : 's'}`
                : 'Start a new conversation'}
            </p>
          </div>

          <QuickSettingsPopover
            settings={settings}
            onSettingsChange={setSettings}
            onOpenFullSettings={() => setIsSettingsOpen(true)}
          />

          {/* Document library */}
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9"
            onClick={() => setIsLibraryOpen(true)}
            title="Document library — upload files for RAG"
          >
            <BookOpen className="h-4 w-4" />
            <span className="sr-only">Document library</span>
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-9 w-9" title="More">
                <MoreHorizontal className="h-4 w-4" />
                <span className="sr-only">More options</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                This chat
              </DropdownMenuLabel>
              <DropdownMenuItem disabled={!activeChat} onClick={() => activeChat && openRename(activeChat.id, activeChat.title)}>
                <Edit2 className="mr-2 h-4 w-4" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!activeChat} onClick={() => activeChat && handleExportChat(activeChat.id)}>
                <Download className="mr-2 h-4 w-4" />
                Export as JSON
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                App
              </DropdownMenuLabel>
              <DropdownMenuItem onClick={() => setIsSettingsOpen(true)}>
                <SettingsIcon className="mr-2 h-4 w-4" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                disabled={!user || chats.length === 0}
                onClick={() => setIsClearHistoryAlertOpen(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Clear all chats
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        {/* ── Chat pane: fills everything below the header ── */}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!isLoaded ? (
            <div className="flex flex-1 items-center justify-center">
              <SohamLoader variant="inline" label="Loading chats…" />
            </div>
          ) : activeChat ? (
            <ChatPanel
              key={activeChat.id}
              chat={activeChat}
              settings={settings}
              messages={activeChatMessages}
              addMessage={addMessage}
              updateMessage={updateMessage}
              finalizeMessage={finalizeMessage}
              initialDraft={handoffDraft}
              onInitialDraftUsed={clearHandoffPrompt}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center px-4">
              <div className="max-w-md space-y-4 text-center">
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <MessageSquarePlus className="h-8 w-8 text-primary" />
                </div>
                <div className="space-y-2">
                  <h2 className="text-xl font-bold md:text-2xl">Start a New Conversation</h2>
                  <p className="text-sm text-muted-foreground md:text-base">
                    Create a new chat to begin talking with SOHAM
                  </p>
                </div>
                <Button onClick={createNewChat} disabled={!user} size="lg" className="gap-2">
                  <MessageSquarePlus className="h-5 w-5" />
                  Chat
                </Button>
              </div>
            </div>
          )}
        </main>

        {/* ── Mobile action bar: New chat + history only ── */}
        <nav className="flex shrink-0 items-center justify-around border-t bg-background/95 px-2 pb-safe pt-1 backdrop-blur md:hidden">
          <button
            className="flex touch-manipulation flex-col items-center gap-0.5 rounded-xl px-4 py-1.5 text-muted-foreground transition-colors active:bg-accent"
            onClick={createNewChat}
            disabled={!user}
          >
            <MessageSquarePlus className="h-5 w-5" />
            <span className="text-[10px] font-medium">New</span>
          </button>
          <MobileChatsButton />
        </nav>
      </SidebarInset>

      <SettingsDialog
        settings={settings}
        onSettingsChange={setSettings}
        open={isSettingsOpen}
        onOpenChange={setIsSettingsOpen}
      />

      {/* ── Rename chat dialog ── */}
      <Dialog
        open={renameDialogOpen}
        onOpenChange={open => {
          setRenameDialogOpen(open);
          if (!open) setRenameChatId(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename chat</DialogTitle>
          </DialogHeader>
          <Input
            ref={renameInputRef}
            value={renameValue}
            onChange={event => setRenameValue(event.target.value.slice(0, 100))}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (renameChatId && renameValue.trim().length > 0) {
                  renameChat(renameChatId, renameValue.trim());
                  setRenameDialogOpen(false);
                  setRenameChatId(null);
                }
              }
              if (event.key === 'Escape') setRenameDialogOpen(false);
            }}
            maxLength={100}
            placeholder="Chat name"
            autoFocus
            className="mt-1"
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel onClick={() => setRenameDialogOpen(false)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (renameChatId && renameValue.trim().length > 0) {
                  renameChat(renameChatId, renameValue.trim());
                  setRenameDialogOpen(false);
                  setRenameChatId(null);
                }
              }}
              disabled={renameValue.trim().length === 0}
            >
              Rename
            </AlertDialogAction>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Delete single chat dialog ── */}
      <AlertDialog
        open={deleteChatDialogOpen}
        onOpenChange={open => {
          setDeleteChatDialogOpen(open);
          if (!open) setDeleteChatId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the chat and all its messages. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteChatId) {
                  deleteChat(deleteChatId);
                  setDeleteChatId(null);
                }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Clear everything (from the overflow menu) ── */}
      <AlertDialog open={isClearHistoryAlertOpen} onOpenChange={setIsClearHistoryAlertOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete every chat?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes all of your chat history from this device and cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmClearHistory}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete everything
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarProvider>
  );
}

// Must be rendered inside SidebarProvider to access useSidebar
function MobileChatsButton() {
  const {toggleSidebar} = useSidebar();
  return (
    <button
      className="flex touch-manipulation flex-col items-center gap-0.5 rounded-xl px-4 py-1.5 text-muted-foreground transition-colors active:bg-accent"
      onClick={toggleSidebar}
    >
      <LayoutDashboard className="h-5 w-5" />
      <span className="text-[10px] font-medium">Chats</span>
    </button>
  );
}
