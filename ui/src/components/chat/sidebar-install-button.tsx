'use client';

import { useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { requestPWAPromptOpen } from '@/hooks/use-pwa-install';

/**
 * The install affordance in the chat sidebar.
 *
 * Two platform paths, and they are genuinely different:
 *
 *  • Chrome/Edge/Android fire `beforeinstallprompt`, which hands us a deferred
 *    event we can call `.prompt()` on later, from a click. That must be the
 *    click path — the browser will not show the dialog without a gesture.
 *
 *  • iOS Safari never fires it. There is no programmatic install at all; the
 *    user shares → "Add to Home Screen". So the button there is a door to the
 *    instructions, not a trigger.
 *
 * `usePWAInstall` already tracks both, but its `canShowInstallUi` stays false
 * until its async IDB read settles, so a button bound only to it pops into the
 * footer a beat after paint. This reads the same sources and keeps the row
 * mounted, disabling it until the answer is known.
 *
 * Hidden entirely when already running as an installed app.
 */
export function SidebarInstallButton() {
  const [deferredPrompt, setDeferredPrompt] = useState<Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  } | null>(null);
  const [isIos, setIsIos] = useState(false);
  // Starts false, not true. The server cannot know whether this is an installed
  // app, so answering "installed" during SSR would omit the button from the
  // HTML and then insert it after hydration — pushing Settings and the account
  // block down on every single load. Assuming "not installed" renders it
  // immediately and lets the effect remove it in the rare PWA case.
  const [isStandalone, setIsStandalone] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);
    setIsIos(/iphone|ipad|ipod/i.test(window.navigator.userAgent));
    setReady(true);

    const onPrompt = (event: Event) => {
      // Kept for a later click. No preventDefault(): prompt() works without it,
      // and calling it suppresses Chrome's own install badge.
      setDeferredPrompt(event as never);
    };
    const onInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // An installed app has nothing to offer here.
  if (isStandalone) return null;

  const canPrompt = Boolean(deferredPrompt);

  const handleClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
        setIsStandalone(true);
      }
      return;
    }
    // iOS, or a desktop browser that has not offered the event yet: open the
    // shared dialog, which carries the platform-specific steps.
    requestPWAPromptOpen();
  };

  return (
    <Button
      variant="outline"
      className="auth-swap h-11 w-full justify-start gap-2 touch-manipulation sm:h-9"
      onClick={handleClick}
      disabled={!ready}
      title={
        canPrompt
          ? 'Install SOHAM as an app on this device'
          : isIos
            ? 'Add SOHAM to your Home Screen'
            : 'How to install SOHAM'
      }
    >
      {isIos && !canPrompt ? (
        <Smartphone className="h-4 w-4" />
      ) : (
        <Download className="h-4 w-4" />
      )}
      Install app
      <span className="ml-auto text-[10px] text-muted-foreground">
        {canPrompt ? 'Add to device' : isIos ? 'Home Screen' : 'How to'}
      </span>
    </Button>
  );
}
