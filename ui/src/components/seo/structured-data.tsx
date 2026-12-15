/**
 * Structured Data Component for Rich Snippets
 * Implements JSON-LD structured data for better search engine understanding
 */

import { structuredData } from '@/lib/seo-config';
import { DEVELOPER_INFO } from '@/lib/developer-info';

interface StructuredDataProps {
  type: 'organization' | 'person' | 'softwareApplication' | 'website' | 'faq' | 'breadcrumb' | 'article' | 'searchAction';
  data?: any;
}

export function StructuredData({ type, data }: StructuredDataProps) {
  let jsonLd: Record<string, any> | null = null;

  switch (type) {
    case 'organization':
      jsonLd = structuredData.organization;
      break;

    case 'person':
      jsonLd = structuredData.person;
      break;

    case 'softwareApplication':
      jsonLd = structuredData.softwareApplication;
      break;

    case 'website':
      // Full WebSite schema — includes SearchAction inline so we don't need a separate script
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        '@id': 'https://soham-ai.vercel.app/#website',
        name: 'SOHAM',
        alternateName: ['SOHAM by CODEEX-AI', 'CODEEX-AI SOHAM'],
        url: 'https://soham-ai.vercel.app',
        description: structuredData.website.description,
        inLanguage: 'en',
        publisher: {
          '@type': 'Organization',
          '@id': 'https://soham-ai.vercel.app/#organization',
          name: 'CODEEX-AI',
        },
        creator: {
          '@type': 'Person',
          '@id': 'https://soham-ai.vercel.app/#person',
          name: DEVELOPER_INFO.name,
        },
      };
      break;

    case 'searchAction':
      // No sitelinks search box. This used to declare a SearchAction on
      // /chat?q=…, but /chat never read that parameter, so the markup promised
      // a feature the product does not have. Google deprecated the sitelinks
      // search box in 2023 besides. Rendered as nothing rather than as a lie.
      jsonLd = null;
      break;

    case 'faq':
      jsonLd = data?.faqs
        ? {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: data.faqs.map((faq: { question: string; answer: string }) => ({
              '@type': 'Question',
              name: faq.question,
              acceptedAnswer: { '@type': 'Answer', text: faq.answer },
            })),
          }
        : structuredData.faq;
      break;

    case 'breadcrumb':
      // Only emitted when a caller passes a real trail. There is no sensible
      // site-wide default: the old one put every page under Chat > Features >
      // Documentation, which is not a path any visitor took.
      jsonLd = data?.items
        ? {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: data.items.map((item: { name: string; url: string }, index: number) => ({
              '@type': 'ListItem',
              position: index + 1,
              name: item.name,
              item: item.url,
            })),
          }
        : null;
      break;

    case 'article':
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: data?.title,
        description: data?.description,
        image: data?.image ?? 'https://soham-ai.vercel.app/Multi-Chat.png',
        author: {
          '@type': 'Person',
          name: data?.author ?? DEVELOPER_INFO.name,
          url: DEVELOPER_INFO.contact.github,
        },
        publisher: {
          '@type': 'Organization',
          name: 'CODEEX-AI',
          logo: {
            '@type': 'ImageObject',
            url: 'https://soham-ai.vercel.app/FINALSOHAM.png',
          },
        },
        datePublished: data?.publishedTime,
        dateModified: data?.modifiedTime ?? data?.publishedTime,
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': data?.url,
        },
      };
      break;

    default:
      return null;
  }

  if (!jsonLd) return null;

  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd, null, 0) }}
    />
  );
}

// Breadcrumb component for navigation
interface BreadcrumbProps {
  items: Array<{ name: string; url: string }>;
}

export function Breadcrumb({ items }: BreadcrumbProps) {
  return (
    <>
      <StructuredData type="breadcrumb" data={{ items }} />
      <nav aria-label="Breadcrumb" className="mb-4">
        <ol className="flex items-center space-x-2 text-sm text-muted-foreground">
          {items.map((item, index) => (
            <li key={item.url} className="flex items-center">
              {index > 0 && <span className="mx-2">/</span>}
              {index === items.length - 1 ? (
                <span className="font-medium text-foreground">{item.name}</span>
              ) : (
                <a
                  href={item.url}
                  className="hover:text-foreground transition-colors"
                >
                  {item.name}
                </a>
              )}
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}

// FAQ structured data component
interface FAQItem {
  question: string;
  answer: string;
}

interface FAQStructuredDataProps {
  faqs: FAQItem[];
}

export function FAQStructuredData({ faqs }: FAQStructuredDataProps) {
  const faqData = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(faq => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer
      }
    }))
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(faqData) }}
    />
  );
}
