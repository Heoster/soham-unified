/**
 * Page-level SEO and GEO metadata, in one table.
 *
 * ── Why this exists separately from seo-config.ts ───────────────────────────
 *
 * `seo-config.ts` holds the site's identity and the entity graph. This file
 * holds the per-page *answer*: what this URL is, who it is for, and what a
 * search engine or an answer engine should say about it.
 *
 * Before this file, 47 of 54 routes had no metadata export at all. Next.js fell
 * back to the root layout's title and description, so a dozen unrelated pages
 * all told Google they were "SOHAM — Adaptive AI Workspace by CODEEX-AI". That
 * is a duplicate-content signal, it wastes every title tag, and an answer engine
 * asked "what does SOHAM do with PDFs?" had nothing on the PDF page to quote.
 *
 * ── The rules every entry follows ───────────────────────────────────────────
 *
 *   • Title ≤ 60 characters, because Google truncates around 600px and an
 *     average glyph is ~11px. The brand is appended by the root template, so
 *     entries here state the subject and never repeat "SOHAM" when they can
 *     avoid it.
 *   • Description 120–158 characters. Long enough to earn a click, short enough
 *     not to be cut mid-sentence — a truncated description reads as broken.
 *   • The description leads with the answer, not with a preamble. Answer engines
 *     extract the opening passage; "SOHAM is a free..." is quotable, "In this
 *     page you will learn about..." is not.
 *   • Keywords exist for completeness only. Google has ignored the meta keywords
 *     tag since 2009 and including a term the page does not satisfy is a promise
 *     the page breaks on arrival. The real entity signal is in the copy, the
 *     headings and the JSON-LD.
 *   • Every entry carries the author, because E-E-A-T ("Experience, Expertise,
 *     Authoritativeness, Trust") is assessed per page, and a page with a named
 *     human behind it outranks an anonymous one on contested queries.
 */

import { DEVELOPER_INFO } from './developer-info';

export const SITE_URL = 'https://soham-ai.vercel.app';
export const SITE_NAME = 'SOHAM';

/** The human behind every page. Used for bylines and Person schema. */
export const AUTHOR = {
  name: DEVELOPER_INFO.fullName,
  alias: DEVELOPER_INFO.name,
  role: DEVELOPER_INFO.company.role,
  company: DEVELOPER_INFO.company.name,
  url: `${SITE_URL}/about`,
} as const;

/**
 * Brand and category entities, named the same way everywhere.
 *
 * Generative engines reconcile an entity by how consistently it is referred to.
 * "CODEEX-AI" written three ways across a site reads as three weak entities
 * rather than one strong one, so the spellings live here and nothing else
 * invents a variant.
 */
export const ENTITIES = {
  product: 'SOHAM',
  company: 'CODEEX-AI',
  companyVariants: ['CODEEX-AI', 'CodeEx-AI', 'Codeex AI', 'CODEEX AI'],
  category: 'adaptive AI workspace',
  /** The expansion people search for by name. */
  expansion: DEVELOPER_INFO.product.expandedName,
  /** The Sanskrit meaning, which is a distinct search intent of its own. */
  mantraMeaning: `Sanskrit mantra meaning "${DEVELOPER_INFO.product.sanskritMeaning}"`,
  founder: DEVELOPER_INFO.fullName,
  founderAlias: DEVELOPER_INFO.name,
  city: DEVELOPER_INFO.location.city,
  state: DEVELOPER_INFO.location.state,
  country: DEVELOPER_INFO.location.country,
} as const;

export interface PageSEO {
  /** ≤ 60 chars. Subject only; the layout appends the brand. */
  title: string;
  /** 120–158 chars. Leads with the answer. */
  description: string;
  /** Path only, e.g. `/features`. Resolved against SITE_URL. */
  path: string;
  keywords?: readonly string[];
  /** Overrides the default Open Graph type. */
  ogType?: 'website' | 'article' | 'profile';
}

/**
 * The pages that should be indexed, one entry each.
 *
 * Deliberately excludes signed-in surfaces (`/chat`, `/account`,
 * `/account-settings`, `/user-management`) and internal tools (`/test-*`):
 * they cannot rank because a crawler hits a sign-in wall, and a sitemap that
 * lists them teaches Google the site has thin pages.
 */
export const PAGES = {
  home: {
    title: 'SOHAM AI — Free Multi-Model AI Workspace',
    description:
      'SOHAM is a free AI workspace by CODEEX-AI. Chat models from Google, Groq and OpenRouter in one window, with cited search, image generation and voice.',
    path: '/',
    keywords: [
      'SOHAM AI',
      'CODEEX-AI',
      'Harsh Saini',
      'multi-model AI chat',
      'free AI workspace India',
      'AI chat with cited sources',
    ],
  },
  soham: {
    title: 'SOHAM: What the Name Means and What It Does',
    description:
      'SOHAM stands for Self Organising Hyper Adaptive Machine, from the Sanskrit mantra meaning "I am That". What the name means, how the AI works and who built it.',
    path: '/soham',
    keywords: [
      'what is SOHAM',
      'SOHAM meaning',
      'Self Organising Hyper Adaptive Machine',
      'So Hum mantra meaning',
      'SOHAM AI',
      'CODEEX-AI',
    ],
  },
  about: {
    title: 'About Harsh Saini (Heoster), Founder of CODEEX-AI',
    description:
      'Harsh Saini, known online as Heoster, founded CODEEX-AI in 2024 and built SOHAM from Khatauli, Uttar Pradesh. The person, the company and why SOHAM exists.',
    path: '/about',
    keywords: [
      'Harsh Saini',
      'Heoster',
      'Harsh Saini CODEEX-AI',
      'founder of CODEEX-AI',
      'Harsh Saini Khatauli',
      'CODEEX-AI founder',
    ],
    ogType: 'profile' as const,
  },
  features: {
    title: 'Features — Search, Images, Voice, PDF and Maths',
    description:
      'What SOHAM does: cited web search, image generation, voice in and out, PDF analysis, photo maths solving and slash commands: all in one composer, free to use.',
    path: '/features',
    keywords: [
      'SOHAM features',
      'AI chat features',
      'AI PDF analyzer',
      'photo maths solver',
      'AI voice chat',
      'CODEEX-AI',
    ],
  },
  models: {
    title: 'AI Models in SOHAM — Gemini, GPT-OSS and Qwen',
    description:
      'Every model in the SOHAM selector and the provider behind it: Gemini 3.6 Flash, GPT-OSS 120B, Qwen 3.8 27B and more. Pick one, or leave Auto to route.',
    path: '/models',
    keywords: [
      'SOHAM models',
      'Gemini 3.6 Flash',
      'GPT-OSS 120B',
      'Qwen 3.8 27B',
      'free AI models',
      'CODEEX-AI',
    ],
  },
  /**
   * `/chat` is deliberately excluded from the sitemap and marked `noindex`.
   *
   * It is behind a sign-in wall, so a crawler that reaches it sees a login
   * screen — indexing that teaches Google the site has a thin page. The entry
   * still exists because the URL is shared and linked, and a shared link needs a
   * real title and preview rather than the root fallback.
   */
  chat: {
    title: 'AI Chat — Free Chat, Coding Help and Search',
    description:
      'Use SOHAM AI chat for coding help, web search, reasoning and everyday questions, with models from Google, Groq and OpenRouter. Sign in to start.',
    path: '/chat',
    keywords: ['SOHAM chat', 'free AI chat', 'AI coding help', 'AI web search'],
  },
  documentation: {
    title: 'Documentation — How to Use SOHAM',
    description:
      'How SOHAM works: model selection and Auto routing, slash commands, web search, image generation, voice, the PDF analyzer and the maths solver.',
    path: '/documentation',
    keywords: [
      'SOHAM documentation',
      'how to use SOHAM',
      'SOHAM commands',
      'SOHAM guide',
      'SOHAM tutorial',
      'CODEEX-AI',
    ],
  },
  faq: {
    title: 'FAQ — Cost, Accounts, Privacy and Age Rules',
    description:
      'Short answers about SOHAM: is it free, do you need an account, where chats are stored, which models exist and why accounts are for users aged 18 and over.',
    path: '/faq',
    keywords: ['SOHAM FAQ', 'is SOHAM free', 'SOHAM privacy', 'SOHAM age limit', 'CODEEX-AI'],
  },
  pricing: {
    title: 'Pricing — SOHAM Is Free to Use',
    description:
      'SOHAM is free: no subscription, no credits and no card. It runs on third-party free tiers, so a model can occasionally be busy. What that means for you.',
    path: '/pricing',
    keywords: ['SOHAM pricing', 'free AI chat', 'SOHAM free', 'CODEEX-AI'],
  },
  build: {
    title: 'How SOHAM Is Built — Stack and Decisions',
    description:
      'The engineering behind SOHAM: Next.js on Vercel, Firebase for sign-in, IndexedDB for chat history, and the routing that picks a model per question.',
    path: '/build',
    keywords: ['SOHAM stack', 'Next.js AI chat', 'Firebase AI app', 'CODEEX-AI engineering'],
  },
  integrations: {
    title: 'Integrations and Tools Beside the Chat',
    description:
      'The tools that sit beside the SOHAM composer: PDF analyzer, visual maths solver, web search, image generation and slash commands, with what each one needs.',
    path: '/integrations',
    keywords: ['SOHAM tools', 'AI PDF analyzer', 'AI maths solver', 'CODEEX-AI'],
  },
  privacy: {
    title: 'Privacy Policy — What Happens to Your Data',
    description:
      'Where your data goes in SOHAM: chats in your browser, messages sent to the provider writing the reply, Firebase sign-in, and the age rule under the DPDP Act.',
    path: '/privacy',
    keywords: ['SOHAM privacy', 'DPDP Act AI', 'AI privacy policy', 'CODEEX-AI'],
  },
  terms: {
    title: 'Terms of Service — Rules for Using SOHAM',
    description:
      'The rules for using SOHAM: acceptable use, the 18-and-over requirement under the DPDP Act, ownership of what you write, and what answers are for.',
    path: '/terms',
    keywords: ['SOHAM terms', 'AI terms of service', 'DPDP age rule', 'CODEEX-AI'],
  },
  contact: {
    title: 'Contact — Support, Bugs and Data Requests',
    description:
      'Reach the SOHAM team for support, a bug report, a privacy or deletion request, or to report a minor using the service. Direct email, plus GitHub and LinkedIn.',
    path: '/contact',
    keywords: ['SOHAM contact', 'CODEEX-AI contact', 'Harsh Saini contact'],
  },
} as const satisfies Record<string, PageSEO>;

export type PageSEOKey = keyof typeof PAGES;

/** Absolute canonical for a page entry. */
export function canonicalUrl(path: string): string {
  return path === '/' ? SITE_URL : `${SITE_URL}${path}`;
}

/**
 * Builds a complete Next.js `Metadata` object from one page entry.
 *
 * Exists so no page hand-writes its own OG block. Hand-written ones drift: a
 * page gets a new title and the Open Graph title keeps the old one, so a share
 * on X or WhatsApp shows a headline the page no longer says. Apple, Google and
 * every social preview read those tags, not the `<title>`.
 *
 * The canonical is always emitted. Next.js does not add one automatically, and
 * a page without a canonical competing with `/docs` vs `/documentation` is how
 * a site ends up splitting its own ranking signals.
 */
export function buildMetadata(page: PageSEO, extra?: {image?: string}): import('next').Metadata {
  const url = canonicalUrl(page.path);
  const image = extra?.image ?? `${SITE_URL}/Multi-Chat.png`;

  return {
    title: page.title,
    description: page.description,
    ...(page.keywords ? { keywords: [...page.keywords] } : {}),
    authors: [{ name: AUTHOR.name, url: AUTHOR.url }],
    creator: AUTHOR.name,
    publisher: ENTITIES.company,
    alternates: { canonical: url },
    openGraph: {
      type: page.ogType ?? 'website',
      title: page.title,
      description: page.description,
      url,
      siteName: SITE_NAME,
      locale: 'en_IN',
      images: [{ url: image, width: 1536, height: 1024, alt: `${SITE_NAME} by ${ENTITIES.company}` }],
    },
    twitter: {
      card: 'summary_large_image',
      title: page.title,
      description: page.description,
      images: [image],
    },
    robots: {
      index: true,
      follow: true,
      googleBot: { index: true, follow: true, 'max-image-preview': 'large', 'max-snippet': -1 },
    },
  };
}
