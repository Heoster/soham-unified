import { Metadata } from 'next';
import { pageSEO, defaultSEO } from './seo-config';

export interface PageMetadataOptions {
  title?: string;
  description?: string;
  keywords?: string[];
  path?: string;
  ogImage?: string;
  noIndex?: boolean;
}

/**
 * Generate comprehensive metadata for any page
 */
export function generatePageMetadata(options: PageMetadataOptions): Metadata {
  const {
    title,
    description,
    keywords = [],
    path = '',
    ogImage = defaultSEO.ogImage,
    noIndex = false,
  } = options;

  // The root layout applies the "%s | SOHAM" template. Appending the brand
  // here as well is how every title on the site ended up saying it twice.
  const fullTitle = title
    ? title.replace(/\s*\|\s*SOHAM\s*$/i, '')
    : typeof defaultSEO.title === 'string'
      ? defaultSEO.title
      : defaultSEO.title.default;

  const finalDescription = description || defaultSEO.description;
  const finalKeywords = [...(defaultSEO.keywords || []), ...keywords];
  const canonicalUrl = `https://soham-ai.vercel.app${path}`;

  return {
    title: fullTitle,
    description: finalDescription,
    keywords: finalKeywords.join(', '),
    authors: [{ name: defaultSEO.author || 'Heoster' }],
    creator: defaultSEO.author,
    publisher: 'SOHAM',
    robots: noIndex ? 'noindex, nofollow' : 'index, follow',
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: fullTitle,
      description: finalDescription,
      url: canonicalUrl,
      siteName: 'SOHAM',
      images: [
        {
          // Matches the actual file (1536x1024); 1200x630 was invented.
          url: ogImage || '/Multi-Chat.png',
          width: 1536,
          height: 1024,
          alt: 'SOHAM chat workspace with the model selector and composer',
        },
      ],
      locale: 'en_US',
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title: fullTitle,
      description: finalDescription,
      images: [ogImage || '/Multi-Chat.png'],
      creator: '@codeex_ai',
    },
    // No placeholder verification codes: an invalid token is a claim that
    // fails loudly in Search Console and does nothing anywhere else.
    // The real Google token lives in src/app/layout.tsx.
    category: 'technology',
  };
}

/**
 * Quick metadata generators for common pages
 */
export const metadataGenerators = {
  home: () => generatePageMetadata({
    title: pageSEO.home.title,
    description: pageSEO.home.description,
    keywords: pageSEO.home.keywords,
    path: '/',
  }),

  chat: () => generatePageMetadata({
    title: pageSEO.chat.title,
    description: pageSEO.chat.description,
    keywords: pageSEO.chat.keywords,
    path: '/chat',
  }),

  features: () => generatePageMetadata({
    title: pageSEO.features.title,
    description: pageSEO.features.description,
    keywords: pageSEO.features.keywords,
    path: '/features',
  }),

  documentation: () => generatePageMetadata({
    title: pageSEO.documentation.title,
    description: pageSEO.documentation.description,
    keywords: pageSEO.documentation.keywords,
    path: '/documentation',
  }),

  about: () => generatePageMetadata({
    title: pageSEO.about.title,
    description: pageSEO.about.description,
    keywords: pageSEO.about.keywords,
    path: '/about',
  }),

  contact: () => generatePageMetadata({
    title: pageSEO.contact.title,
    description: pageSEO.contact.description,
    keywords: pageSEO.contact.keywords,
    path: '/contact',
  }),

  privacy: () => generatePageMetadata({
    title: pageSEO.privacy.title,
    description: pageSEO.privacy.description,
    keywords: pageSEO.privacy.keywords,
    path: '/privacy',
  }),

  terms: () => generatePageMetadata({
    title: pageSEO.terms.title,
    description: pageSEO.terms.description,
    keywords: pageSEO.terms.keywords,
    path: '/terms',
  }),

  models: () => generatePageMetadata({
    title: pageSEO.models.title,
    description: pageSEO.models.description,
    keywords: pageSEO.models.keywords,
    path: '/models',
  }),

  pricing: () => generatePageMetadata({
    title: 'Pricing - Free to Use | SOHAM',
    description: 'SOHAM is free to use. There are no paid plans, subscriptions or credits today. Rate limits apply, and some models depend on provider quotas.',
    keywords: ['free ai', 'free pricing', 'no cost ai', 'free chatgpt', 'SOHAM pricing'],
    path: '/pricing',
  }),

  blog: () => generatePageMetadata({
    title: 'Blog — Build Notes and Release Updates',
    description: 'SOHAM blog: Latest AI news, tutorials, model comparisons, tips & tricks. Learn about Gemini, Groq, OpenRouter and more. Stay updated with AI technology.',
    keywords: ['ai blog', 'ai news', 'ai tutorials', 'model comparisons', 'SOHAM blog'],
    path: '/blog',
  }),

  careers: () => generatePageMetadata({
    title: 'Careers — Work on SOHAM',
    description: 'Careers at CODEEX-AI, the company behind SOHAM. There are no open roles right now; get in touch if you would like to collaborate.',
    keywords: ['ai careers', 'startup jobs', 'remote work', 'ai developer jobs', 'SOHAM careers'],
    path: '/careers',
  }),

  integrations: () => generatePageMetadata({
    title: 'Integrations - API & Third-Party Tools | SOHAM',
    description: 'SOHAM integrations: the HTTP endpoints behind the web app, plus integrations that are planned but not available yet.',
    keywords: ['api integration', 'webhooks', 'browser extension', 'mobile app', 'SOHAM api'],
    path: '/integrations',
  }),

  support: () => generatePageMetadata({
    title: 'Support — Help, FAQs and Troubleshooting',
    description: 'SOHAM support center. Find answers to common questions, troubleshooting guides, tutorials, and contact information. Get help with AI models.',
    keywords: ['support', 'help center', 'faq', 'troubleshooting', 'SOHAM support'],
    path: '/support',
  }),

  visualMath: () => generatePageMetadata({
    title: 'Visual Math Solver - Solve Equations from Images | SOHAM',
    description: 'Upload math equation images and get instant solutions. SOHAM visual math solver uses AI to recognize and solve equations with step-by-step explanations.',
    keywords: ['math solver', 'image equation solver', 'visual math', 'ai math', 'SOHAM math'],
    path: '/visual-math',
  }),

  pdfAnalyzer: () => generatePageMetadata({
    title: 'PDF Analyzer - AI-Powered Document Analysis | SOHAM',
    description: 'Analyze PDF documents with AI. Upload PDFs up to 5MB, ask questions, get summaries. SOHAM PDF analyzer extracts insights from your documents.',
    keywords: ['pdf analyzer', 'document analysis', 'pdf ai', 'document reader', 'SOHAM pdf'],
    path: '/pdf-analyzer',
  }),
};
