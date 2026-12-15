/**
 * SEO Configuration for SOHAM
 * Centralized SEO settings and structured data
 * Enhanced with comprehensive developer information and high-level optimization
 */

import { DEVELOPER_INFO } from './developer-info';
import { PAGES } from './seo-pages';
import { formatProviderList, getEnabledModels, groupModels } from './model-catalog';

// Provider and model facts come from the same config as the model selector.
const ENABLED_MODELS = getEnabledModels();
const PROVIDERS = formatProviderList(ENABLED_MODELS);
const PROVIDER_COUNT = groupModels(ENABLED_MODELS, 'provider').length;
const MODEL_SUMMARY = groupModels(ENABLED_MODELS, 'provider')
  .map(({ models }) => `${models[0].providerLabel} (${models.map((model) => model.shortName).join(', ')})`)
  .join(', ');
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const PROVIDER_COUNT_WORD = NUMBER_WORDS[PROVIDER_COUNT] ?? String(PROVIDER_COUNT);

/**
 * What a page title should say AFTER the subject.
 *
 * The root layout appends " | SOHAM", so a page title here must not repeat the
 * brand — the site shipped every one of its titles as
 * "... | SOHAM by CODEEX-AI | SOHAM" because it did. State the subject here and
 * let the layout say whose site it is.
 */
export const BRAND = 'SOHAM';
export const BRAND_SUFFIX = ` | ${BRAND}`;

/** When the product description in this file last actually changed. */
const SOFTWARE_LAST_MODIFIED = '2026-11-18';

export interface SEOConfig {
  title: string | { default: string; template: string };
  description: string;
  keywords?: string[];
  canonical?: string;
  ogImage?: string;
  ogType?: string;
  twitterCard?: string;
  author?: string;
  publishedTime?: string;
  modifiedTime?: string;
  section?: string;
  tags?: string[];
  locale?: string;
  alternateLocales?: string[];
}

export const defaultSEO: SEOConfig = {
  title: {
    default: 'SOHAM — Adaptive AI Workspace by CODEEX-AI',
    template: '%s | SOHAM'
  },
  description:
    `SOHAM is an adaptive AI workspace by CODEEX-AI. Chat with models from ${PROVIDERS}, with web search, image generation, voice input, read-aloud replies, PDF analysis and an image math solver. Built by Heoster.`,
  // Only terms a page on this site actually satisfies. A keyword nobody
  // answers ("claude alternative free") is not a ranking strategy — it is a
  // promise the page breaks on arrival, and Google discounts the whole set.
  keywords: [
      'SOHAM',
      'SOHAM AI',
      'CODEEX-AI',
      'Heoster',
      'Soham meaning',
      'So Hum mantra',
      'free ai chat',
      'multi model ai chat',
      'ai chat with model choice',
      'gemini 3.6 flash',
      'gpt-oss 120b',
      'qwen 3.8 27b',
      'ai image generation',
      'ai voice chat',
      'pdf analyzer',
      'ai math solver',
      'ai web search',
      'ai for students',
      'ai chat india',
    ],
  ogImage: 'https://soham-ai.vercel.app/Multi-Chat.png',
  ogType: 'website',
  twitterCard: 'summary_large_image',
  author: `${DEVELOPER_INFO.name} (${DEVELOPER_INFO.realName})`,
  locale: 'en_US',
  alternateLocales: [],
};

/**
 * Per-page SEO now lives in `seo-pages.ts`.
 *
 * kept as a re-export shim so nothing importing `pageSEO` breaks, but every
 * entry below is **derived** from the single table in `seo-pages.ts` rather than
 * written here.
 *
 * ── Why this changed ────────────────────────────────────────────────────────
 *
 * There used to be two sources of truth for the same page. This file said
 * `/about` was "About Heoster — 16-Year-Old Founder of CODEEX-AI & Creator of
 * SOHAM" (81 characters, truncated in every result) and `seo-pages.ts` said
 * something shorter and accurate. Whichever a page happened to import decided
 * what Google saw, and the two were not kept in step.
 *
 * One table now, length-checked by `seo-pages.test.ts`.
 */

export const pageSEO = Object.fromEntries(
  Object.entries(PAGES).map(([key, page]) => [
    key,
    {
      title: page.title,
      description: page.description,
      keywords: page.keywords ? [...page.keywords] : undefined,
    },
  ]),
) as Record<keyof typeof PAGES, { title: string; description: string; keywords?: string[] }>;

// Structured data for rich snippets
export const structuredData = {
  organization: {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': 'https://soham-ai.vercel.app/#organization',
    name: 'CODEEX-AI',
    alternateName: ['SOHAM', 'CodeEx-AI', 'Codeex AI'],
    url: 'https://soham-ai.vercel.app',
    logo: 'https://soham-ai.vercel.app/FINALSOHAM.png',
    description: `CODEEX-AI is the company behind SOHAM, an adaptive AI workspace for chat, coding help, math solving, PDF analysis and voice workflows.`,
    foundingDate: DEVELOPER_INFO.company.founded,
    foundingLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: DEVELOPER_INFO.location.city,
        addressRegion: DEVELOPER_INFO.location.state,
        addressCountry: DEVELOPER_INFO.location.country,
      },
    },
    founder: {
      '@type': 'Person',
      name: DEVELOPER_INFO.name,
      alternateName: DEVELOPER_INFO.realName,
      age: DEVELOPER_INFO.age,
      jobTitle: DEVELOPER_INFO.company.role,
      description: `${DEVELOPER_INFO.age}-year-old visionary developer and founder of ${DEVELOPER_INFO.company.name}. ${DEVELOPER_INFO.education.class} student at ${DEVELOPER_INFO.education.school}.`,
      address: {
        '@type': 'PostalAddress',
        addressLocality: DEVELOPER_INFO.location.city,
        addressRegion: DEVELOPER_INFO.location.state,
        addressCountry: DEVELOPER_INFO.location.country,
      },
      email: DEVELOPER_INFO.contact.email,
      alumniOf: {
        '@type': 'EducationalOrganization',
        name: DEVELOPER_INFO.education.school,
      },
      knowsAbout: DEVELOPER_INFO.skills,
      sameAs: [
        DEVELOPER_INFO.contact.github,
        DEVELOPER_INFO.contact.linkedin,
        DEVELOPER_INFO.contact.twitter,
      ],
    },
    contactPoint: {
      '@type': 'ContactPoint',
      email: DEVELOPER_INFO.contact.email,
      contactType: 'Customer Support',
      availableLanguage: ['English', 'Hindi'],
    },
    sameAs: [
      DEVELOPER_INFO.contact.github,
      DEVELOPER_INFO.contact.linkedin,
      DEVELOPER_INFO.contact.twitter,
    ],
    slogan: DEVELOPER_INFO.vision,
    numberOfEmployees: {
      '@type': 'QuantitativeValue',
      value: 1,
    },
  },
  person: {
    '@context': 'https://schema.org',
    '@type': 'Person',
    '@id': 'https://soham-ai.vercel.app/#person',
    name: DEVELOPER_INFO.name,
    alternateName: [DEVELOPER_INFO.fullName, DEVELOPER_INFO.realName],
    givenName: DEVELOPER_INFO.realName,
    familyName: DEVELOPER_INFO.fullName.split(' ').slice(1).join(' '),
    additionalName: DEVELOPER_INFO.alias,
    age: DEVELOPER_INFO.age,
    gender: 'Male',
    birthPlace: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: DEVELOPER_INFO.location.city,
        addressRegion: DEVELOPER_INFO.location.state,
        addressCountry: DEVELOPER_INFO.location.country,
      },
    },
    homeLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: DEVELOPER_INFO.location.city,
        addressRegion: DEVELOPER_INFO.location.state,
        addressCountry: DEVELOPER_INFO.location.country,
      },
    },
    jobTitle: DEVELOPER_INFO.company.role,
    worksFor: {
      '@type': 'Organization',
      name: DEVELOPER_INFO.company.name,
    },
    alumniOf: {
      '@type': 'EducationalOrganization',
      name: DEVELOPER_INFO.education.school,
    },
    email: DEVELOPER_INFO.contact.email,
    url: 'https://soham-ai.vercel.app',
    image: 'https://soham-ai.vercel.app/FINALSOHAM.png',
    description: `${DEVELOPER_INFO.name} is a ${DEVELOPER_INFO.age}-year-old founder-builder and the developer behind SOHAM. Currently studying ${DEVELOPER_INFO.education.class} ${DEVELOPER_INFO.education.stream} at ${DEVELOPER_INFO.education.school}, he is building a human-centered AI platform inspired by the Sanskrit meaning of Soham: "I am That."`,
    knowsAbout: DEVELOPER_INFO.skills.concat(DEVELOPER_INFO.aiTechnologies),
    knowsLanguage: ['English', 'Hindi'],
    sameAs: [
      DEVELOPER_INFO.contact.github,
      DEVELOPER_INFO.contact.linkedin,
      DEVELOPER_INFO.contact.twitter,
      DEVELOPER_INFO.contact.instagram,
      DEVELOPER_INFO.contact.portfolio,
    ],
  },
  softwareApplication: {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'SOHAM',
    alternateName: ['SOHAM by CODEEX-AI', 'CODEEX-AI SOHAM'],
    applicationCategory: 'ProductivityApplication',
    applicationSubCategory: 'Artificial Intelligence Platform',
    operatingSystem: 'Web Browser, iOS, Android, Windows, macOS, Linux',
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
    },
    description: `SOHAM is an adaptive AI workspace from CODEEX-AI. Chat with models from ${PROVIDERS}, pick one yourself or use Auto mode, and use web search, image generation, voice input, read-aloud replies, a PDF analyzer and an image math solver. Free to use; sign-in required.`,
    keywords: 'SOHAM, CODEEX-AI, Heoster, adaptive AI workspace, multi-model AI chat, Google Gemini, Groq, OpenRouter, AI image generation, voice AI, PDF analyzer, image math solver',
    featureList: [
      `Chat with models from ${PROVIDERS}`,
      'Auto (Smart Routing) or manual model selection',
      'Streaming replies labelled with the model that answered',
      'Web search with the /search command',
      'AI image generation in chat',
      'Voice input and read-aloud replies',
      'PDF analyzer: ask questions about an uploaded PDF',
      'Image math solver with step-by-step solutions',
      'Slash commands for tools: /weather, /news, /search, /translate, /define and more',
      'Chat history stored in the browser, with export to JSON',
      'Installable Progressive Web App',
    ],
    author: {
      '@type': 'Person',
      name: DEVELOPER_INFO.name,
      age: DEVELOPER_INFO.age,
    },
    creator: {
      '@type': 'Person',
      name: DEVELOPER_INFO.name,
      age: DEVELOPER_INFO.age,
    },
    publisher: {
      '@type': 'Organization',
      name: 'CODEEX-AI',
      url: 'https://soham-ai.vercel.app',
    },
    brand: {
      '@type': 'Brand',
      name: 'SOHAM',
      slogan: 'Self Organising Hyper Adaptive Machine',
    },
    datePublished: '2024-01-01',
    // Not `new Date()`: stamping every build as a modification tells crawlers
    // the product changed today, every day, which is not true and is ignored.
    dateModified: SOFTWARE_LAST_MODIFIED,
    inLanguage: 'en',
    screenshot: 'https://soham-ai.vercel.app/Multi-Chat.png',
  },
  website: {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': 'https://soham-ai.vercel.app/#website',
    name: 'SOHAM',
    alternateName: ['SOHAM by CODEEX-AI', 'CODEEX-AI SOHAM'],
    url: 'https://soham-ai.vercel.app',
    description: `SOHAM is the AI product from CODEEX-AI for chat, coding help, PDF analysis, image math solving, and voice workflows. The brand is inspired by the Sanskrit mantra Soham, meaning "I am That."`,
    publisher: {
      '@type': 'Organization',
      name: 'CODEEX-AI',
      url: 'https://soham-ai.vercel.app',
    },
    inLanguage: 'en',
    creator: {
      '@type': 'Person',
      name: DEVELOPER_INFO.name,
      age: DEVELOPER_INFO.age,
    },
  },
  faq: {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: 'What does SOHAM mean?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `SOHAM has two connected meanings. In the product, it stands for "${DEVELOPER_INFO.product.expandedName}". The name is also inspired by the Sanskrit mantra Soham (So Hum), meaning "${DEVELOPER_INFO.product.sanskritMeaning}". In spiritual philosophy, it points to the unity of the individual self with universal consciousness and is often used in meditation with breath awareness.`,
        },
      },
      {
        '@type': 'Question',
        name: 'Who created SOHAM?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `SOHAM was created by ${DEVELOPER_INFO.name} (also known as ${DEVELOPER_INFO.realName}), a ${DEVELOPER_INFO.age}-year-old founder-builder from ${DEVELOPER_INFO.location.city}, ${DEVELOPER_INFO.location.state}, India. He is currently studying ${DEVELOPER_INFO.education.class} ${DEVELOPER_INFO.education.stream} at ${DEVELOPER_INFO.education.school}. He founded ${DEVELOPER_INFO.company.name} in ${DEVELOPER_INFO.company.founded} to build more accessible, human-centered AI tools.`,
        },
      },
      {
        '@type': 'Question',
        name: 'Is SOHAM free to use?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `Yes. There is nothing to pay for in SOHAM today: no subscriptions and no credits. Usage limits apply because SOHAM relies on third-party AI providers. ${DEVELOPER_INFO.name}'s mission is: "${DEVELOPER_INFO.mission}"`,
        },
      },
      {
        '@type': 'Question',
        name: 'What AI models does SOHAM support?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `SOHAM offers models from ${MODEL_SUMMARY}. You can pick a model or use Auto mode.`,
        },
      },
      {
        '@type': 'Question',
        name: 'How can I contact the developer?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `You can contact ${DEVELOPER_INFO.name} at ${DEVELOPER_INFO.contact.email}, or connect on LinkedIn (${DEVELOPER_INFO.social.linkedin}), GitHub (@${DEVELOPER_INFO.social.github}), Twitter (@${DEVELOPER_INFO.social.Twitter}), or Instagram (@${DEVELOPER_INFO.social.instagram}).`,
        },
      },
      {
        '@type': 'Question',
        name: 'What makes SOHAM unique?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `SOHAM is built by a ${DEVELOPER_INFO.age}-year-old student developer from ${DEVELOPER_INFO.location.city}, India. It brings models from ${PROVIDER_COUNT_WORD} AI providers into one workspace with Auto mode, web search, image generation, voice, PDF analysis and an image math solver. It was tested by a group of friends including Vidhan, Avineet, Vansh, Aayush, Varun, Pankaj, Masum, Sachin, Pardhuman, Shivansh, Vaibhav, Kartik and Harsh.`,
        },
      },
      {
        '@type': 'Question',
        name: 'What features does SOHAM offer?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: `SOHAM offers streaming chat with models from ${PROVIDER_COUNT_WORD} providers, Auto mode or manual model choice, code help, step-by-step maths with /solve, web search with /search, summaries with /summarize, image generation, voice input and read-aloud replies, a PDF analyzer (up to 5 MB), an image math solver, chat export to JSON and an installable PWA. It is free to use with a free account.`,
        },
      },
    ],
  },
};

// Analytics tracking helper
export function trackPageView(pathname: string, title?: string) {
  if (typeof window !== 'undefined' && (window as any).gtag) {
    (window as any).gtag('config', 'G-YH87NZPSKB', {
      page_path: pathname,
      page_title: title,
    });
  }
}

// Track custom events
export function trackEvent(eventName: string, eventParams?: Record<string, any>) {
  if (typeof window !== 'undefined' && (window as any).gtag) {
    (window as any).gtag('event', eventName, eventParams);
  }
}
