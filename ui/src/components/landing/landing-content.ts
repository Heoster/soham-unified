/**
 * Shared copy for the landing page.
 *
 * Every statement here must be backed by code in this repository. Do not add
 * usage numbers, ratings, uptime figures, competitor comparisons, or "forever"
 * promises. Model counts come from `src/lib/models-config.json` at build time
 * (see `landing-model-stats.ts`), so they stay in sync with the model selector.
 */

export interface LandingProviderGroup {
  /** Provider key from models-config.json, e.g. "groq". */
  id: string;
  /** Human-readable provider name, e.g. "Hugging Face". */
  name: string;
  /** Display names of the enabled models for this provider. */
  models: string[];
}

export interface LandingModelStats {
  /** Number of enabled models, i.e. what the chat model selector lists. */
  total: number;
  providers: LandingProviderGroup[];
}

export interface LandingFaq {
  question: string;
  answer: string;
}

export interface LandingNavLink {
  label: string;
  href: string;
}

export const LANDING_NAV_LINKS: LandingNavLink[] = [
  { label: 'Try it', href: '#try' },
  { label: 'Features', href: '#features' },
  { label: 'Models', href: '#models' },
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Your data', href: '#your-data' },
  { label: 'FAQ', href: '#faq' },
  { label: 'Docs', href: '/documentation' },
];

/** Joins items as "A, B and C". */
export function formatList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * FAQ shown on the page and emitted as FAQPage JSON-LD. Both use this one
 * source so the structured data always matches the visible answers.
 */
export function buildLandingFaqs({ total, providers }: LandingModelStats): LandingFaq[] {
  const providerNames = formatList(providers.map((provider) => provider.name));

  /*
   * Answers are two sentences at most.
   *
   * They were up to 65 words each. That is a paragraph wearing a question mark,
   * and in an accordion the open state is the one place a reader has actively
   * asked for detail — giving them a wall there is the least defensible place
   * on the page to put one. The full explanation still exists; it is in the
   * privacy policy and the docs, which this section links to.
   *
   * These strings also feed the FAQPage structured data, so the shortened text
   * must stay the literal answer visible on the page — schema that disagrees
   * with the rendered content is a penalty risk, not a formatting detail.
   */
  return [
    {
      question: 'Is SOHAM free to use?',
      answer:
        'Yes — no subscriptions, no credits. It runs on third-party AI providers, so a model can be temporarily unavailable when its provider is busy.',
    },
    {
      question: 'Do I need an account?',
      answer: 'Yes. Sign in with Google, or with an email address and password.',
    },
    {
      question: 'Which AI models can I use?',
      answer: `${total} models from ${providerNames}. Pick one, or leave it on Auto — each reply shows which model wrote it.`,
    },
    {
      question: 'Where are my chats stored?',
      answer:
        "In your browser's IndexedDB, on that device. Your messages and their recent context are sent to SOHAM and to the provider writing the reply.",
    },
    {
      question: 'Can SOHAM search the web or create images?',
      answer:
        'Yes. Start with /search for a cited answer, or describe a picture and it is generated in the chat.',
    },
    {
      question: 'Does SOHAM work on my phone?',
      answer: "Yes, in any modern browser, and it installs as an app from your browser's menu.",
    },
    {
      question: 'Who builds SOHAM?',
      answer: 'Heoster (Harsh), founder of CODEEX-AI, in Khatauli, Uttar Pradesh.',
    },
  ];
}
