
import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import './globals.css';
import 'katex/dist/katex.min.css';
import {ThemeProvider} from '@/components/theme-provider';
import {Toaster} from '@/components/ui/toaster';
import {Toaster as SonnerToaster} from 'sonner';
import {AuthProvider} from '@/hooks/use-auth';
import LoadingManager from '@/components/loading-manager';
import PageTransition from '@/components/page-transition';
import { PWAPrompt } from '@/components/pwa-prompt';
import { formatProviderList } from '@/lib/model-catalog';
import { ServerKeepAlive } from '@/components/server-keepalive';
import { ServerHealthProbe } from '@/components/server-health-probe';
import { NotificationListener } from '@/components/notification-listener';
import { validateStartup } from '@/lib/startup-validation';
import { StructuredData } from '@/components/seo/structured-data';
import { entityGraph } from '@/lib/seo-entities';
import { defaultSEO } from '@/lib/seo-config';
import { DEVELOPER_INFO } from '@/lib/developer-info';
import { ErrorBoundary } from '@/components/error-boundary';
import { Analytics } from '@/components/analytics';
import { STALE_ASSET_RECOVERY_SCRIPT } from '@/lib/stale-asset-recovery';
import { AdSenseScript } from '@/components/ads/adsense-script';
import { ConsentBanner } from '@/components/ads/consent-banner';

// Run startup validation on server-side only
if (typeof window === 'undefined') {
  validateStartup();
}

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://soham-ai.vercel.app'),
  title: defaultSEO.title,
  description: defaultSEO.description,
  keywords: defaultSEO.keywords,
  authors: [
    { 
      name: `${DEVELOPER_INFO.name} (${DEVELOPER_INFO.realName})`, 
      url: DEVELOPER_INFO.contact.github 
    }
  ],
  creator: DEVELOPER_INFO.name,
  publisher: DEVELOPER_INFO.company.name,
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: DEVELOPER_INFO.company.name,
    startupImage: '/FINALSOHAM.png',
  },
  icons: {
    // Sizes the browser can actually use. FINALSOHAM.png is 1024px/86 KB and
    // was being served for every 16px tab icon.
    icon: [
      { url: '/soham-logo.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
    shortcut: '/icons/icon-192x192.png',
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: process.env.NEXT_PUBLIC_SITE_URL || 'https://soham-ai.vercel.app',
    siteName: 'SOHAM',
    title: 'SOHAM — Adaptive AI Workspace by CODEEX-AI',
    description: `Chat with AI models from ${formatProviderList()}. Code, solve maths, analyze PDFs and search the web. Free to use with a free account.`,
    images: [
      {
        // The real size of Multi-Chat.png. A wrong declaration is not cosmetic:
        // scrapers that trust it crop or letterbox the card.
        url: 'https://soham-ai.vercel.app/Multi-Chat.png',
        width: 1536,
        height: 1024,
        alt: 'SOHAM chat workspace showing a conversation with the model selector and composer',
        type: 'image/png',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'SOHAM — Adaptive AI Workspace by CODEEX-AI',
    description: `Chat with AI models from ${formatProviderList()}. Code, solve maths, analyze PDFs and search the web. Free to use with a free account.`,
    site: '@The_Heoster_',
    creator: '@The_Heoster_',
    images: ['https://soham-ai.vercel.app/Multi-Chat.png'],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  verification: {
    google: 'BOhoSA2Bv_SY0gWI4wdYE6gPRxqXimqYLLMrYQxVN4k',
  },
  category: 'technology',
  classification: 'Artificial Intelligence Platform',
  other: {
    'mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-status-bar-style': 'black-translucent',
    'msapplication-TileColor': '#0e1425',
    'msapplication-config': '/browserconfig.xml',
    'developer': DEVELOPER_INFO.name,
    'developer-age': DEVELOPER_INFO.age.toString(),
    'developer-location': `${DEVELOPER_INFO.location.city}, ${DEVELOPER_INFO.location.country}`,
    'developer-email': DEVELOPER_INFO.contact.email,
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  themeColor: '#0e1425',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {process.env.NODE_ENV === 'production' && (
          // Reloads once with fresh files if this page's scripts or styles are gone
          <script dangerouslySetInnerHTML={{ __html: STALE_ASSET_RECOVERY_SCRIPT }} />
        )}
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-YH87NZPSKB"
          strategy="afterInteractive"
        />
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', 'G-YH87NZPSKB');
          `}
        </Script>
        {/*
          Site-wide nodes belong on one URL, not on all 54. Emitting them from
          the root layout repeated the same Organization, Person,
          SoftwareApplication and WebSite across every page, and injected a
          six-level breadcrumb (Home > Chat > Features > Documentation > About)
          into pages that are not under any of it — a hierarchy that does not
          exist. /about carries the Person node, / carries the rest.
        */}
        {/*
          AdSense is NOT loaded here, even though its documented snippet is a
          plain <script> for <head>. It sets advertising cookies the moment it
          runs, so it is mounted from the component below, which waits for the
          visitor's consent. See components/ads/adsense-script.tsx.
        */}
        <AdSenseScript />
        {/*
          The entity graph, once, on every URL.
          
          This is the one piece of structured data that must NOT be scoped to a
          single page. Person, Organization, SoftwareApplication and WebSite are
          linked by @id, so emitting them together tells every crawler that
          Harsh Saini founded CODEEX-AI, which publishes SOHAM — one entity with
          three names rather than three unrelated ones. Splitting it across
          pages breaks the references and the graph stops corroborating itself.

          It is also small (about 4 KB uncompressed) and identical on every
          route, so it compresses to nothing on repeat visits.
        */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(entityGraph()) }}
        />
        <link rel="author" href={DEVELOPER_INFO.contact.github} />
        <link rel="me" href={DEVELOPER_INFO.contact.linkedin} />
        <link rel="me" href={DEVELOPER_INFO.contact.twitter} />
      </head>
      <body className="font-body antialiased">
        <ErrorBoundary>
          <AuthProvider>
            <ThemeProvider
              attribute="class"
              defaultTheme="dark"
              enableSystem
              disableTransitionOnChange
            >
              <Analytics />
              <ServerKeepAlive />
              {/* Every page load asks the backend how it is and prints the
                  answer to the console — no key or backend URL in the browser. */}
              <ServerHealthProbe />
              <LoadingManager />
              <NotificationListener />
              <PageTransition>
                {children}
              </PageTransition>
              <PWAPrompt />
              {/* One decision, asked once, remembered on the device. */}
              <ConsentBanner />
              <Toaster />
              <SonnerToaster position="top-right" richColors />
            </ThemeProvider>
          </AuthProvider>
        </ErrorBoundary>
      </body>
    </html>
  );
}
