/**
 * The entity graph: one JSON-LD `@graph` that ties the site's named things
 * together.
 *
 * ── Why a graph instead of five separate scripts ────────────────────────────
 *
 * A search engine or an answer engine has to decide what an entity *is* before
 * it can cite it. Told separately, "SOHAM", "CODEEX-AI" and "Harsh Saini" are
 * three unconnected names that might be anything. Told as a graph — this Person
 * founded that Organization, which publishes this SoftwareApplication — they are
 * mutually corroborating and each one strengthens the others.
 *
 * That is the difference between being mentioned and being an entity. Google's
 * Knowledge Graph and the retrievers behind AI answers both work this way: they
 * reconcile by `@id`, and a `founder` property pointing at a Person `@id` is a
 * far stronger statement than a paragraph saying the same thing.
 *
 * ── What is deliberately absent ────────────────────────────────────────────
 *
 *   • No `aggregateRating` or `review`. The site has no verified ratings, and
 *     inventing them is a structured-data spam violation that can cost the whole
 *     domain its rich results.
 *   • No `offers.price` above zero. It is free; `price: '0'` is the true value.
 *   • No `FAQPage` for Google rich results. Google retired FAQ rich results for
 *     most sites in 2023, but the markup is still read by other engines and by
 *     assistants, and it must match visible text — so it is emitted only where
 *     the questions are actually rendered on the page.
 *   • No fake `dateModified` of "today". A page that claims to change daily and
 *     does not is a freshness signal that stops working.
 */

import { DEVELOPER_INFO } from './developer-info';
import { AGE_POLICY } from './ai-age-policy';
import { AUTHOR, ENTITIES, SITE_NAME, SITE_URL } from './seo-pages';
import { getEnabledModels, groupModels } from './model-catalog';

const ORG_ID = `${SITE_URL}/#organization`;
const PERSON_ID = `${SITE_URL}/#person`;
const PRODUCT_ID = `${SITE_URL}/#software`;
const SITE_ID = `${SITE_URL}/#website`;

const ENABLED = getEnabledModels();
const PROVIDER_COUNT = groupModels(ENABLED, 'provider').length;

/**
 * The Person node.
 *
 * `sameAs` is the single most valuable property here: it is what lets a crawler
 * connect this site's Harsh Saini to the GitHub and LinkedIn accounts of the
 * same person, rather than treating them as a stranger with a familiar name.
 */
function personNode() {
  return {
    '@type': 'Person',
    '@id': PERSON_ID,
    name: AUTHOR.name,
    alternateName: [AUTHOR.alias, DEVELOPER_INFO.realName],
    givenName: DEVELOPER_INFO.realName,
    familyName: 'Saini',
    jobTitle: DEVELOPER_INFO.company.role,
    description: `${AUTHOR.name}, known online as ${AUTHOR.alias}, is the founder of ${ENTITIES.company} and the developer of ${SITE_NAME}, an adaptive AI workspace built in ${ENTITIES.city}, ${ENTITIES.state}, India.`,
    url: AUTHOR.url,
    image: `${SITE_URL}/harsh.png`,
    email: DEVELOPER_INFO.contact.email,
    knowsLanguage: ['en', 'hi'],
    knowsAbout: [
      'Artificial intelligence',
      'Large language models',
      'Model routing',
      'Next.js',
      'TypeScript',
      'Firebase',
      'Web application development',
    ],
    worksFor: { '@id': ORG_ID },
    founder: { '@id': ORG_ID },
    nationality: { '@type': 'Country', name: 'India' },
    address: {
      '@type': 'PostalAddress',
      addressLocality: ENTITIES.city,
      addressRegion: ENTITIES.state,
      addressCountry: 'IN',
    },
    sameAs: [
      DEVELOPER_INFO.contact.github,
      DEVELOPER_INFO.contact.linkedin,
      DEVELOPER_INFO.contact.twitter,
      DEVELOPER_INFO.contact.instagram,
      DEVELOPER_INFO.contact.portfolio,
    ],
  };
}

function organizationNode() {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: ENTITIES.company,
    alternateName: [...ENTITIES.companyVariants].filter(name => name !== ENTITIES.company),
    url: SITE_URL,
    logo: {
      '@type': 'ImageObject',
      url: `${SITE_URL}/FINALSOHAM.png`,
      width: 1024,
      height: 1024,
    },
    description: `${ENTITIES.company} is an independent AI studio in ${ENTITIES.city}, ${ENTITIES.state}, India. It builds ${SITE_NAME}, an ${ENTITIES.category}.`,
    foundingDate: DEVELOPER_INFO.company.founded,
    founder: { '@id': PERSON_ID },
    numberOfEmployees: { '@type': 'QuantitativeValue', value: 1 },
    address: {
      '@type': 'PostalAddress',
      addressLocality: ENTITIES.city,
      addressRegion: ENTITIES.state,
      addressCountry: 'IN',
    },
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: DEVELOPER_INFO.contact.email,
      availableLanguage: ['English', 'Hindi'],
    },
    knowsAbout: ['Artificial intelligence', 'Large language models', 'Multi-model routing'],
    sameAs: [DEVELOPER_INFO.contact.github, DEVELOPER_INFO.contact.linkedin, DEVELOPER_INFO.contact.twitter],
  };
}

function softwareNode() {
  return {
    '@type': 'SoftwareApplication',
    '@id': PRODUCT_ID,
    name: SITE_NAME,
    alternateName: [`${SITE_NAME} by ${ENTITIES.company}`, `${ENTITIES.company} ${SITE_NAME}`],
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: ENTITIES.category,
    operatingSystem: 'Any modern web browser',
    url: SITE_URL,
    description: `${SITE_NAME} is a free ${ENTITIES.category} by ${ENTITIES.company}. It puts AI models from ${PROVIDER_COUNT} providers behind one composer with cited web search, image generation, voice, PDF analysis and photo maths solving.`,
    author: { '@id': PERSON_ID },
    creator: { '@id': PERSON_ID },
    publisher: { '@id': ORG_ID },
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'INR',
      availability: 'https://schema.org/InStock',
    },
    featureList: [
      'One composer with models from multiple providers',
      'Auto routing that picks a model per question',
      'Web search with linked sources',
      'Image generation in the conversation',
      'Voice input and read-aloud replies',
      'PDF analysis with questions about the document',
      'Maths solving from a photograph',
      'Chat history stored in the browser',
      'Installable as an app',
    ],
    inLanguage: 'en',
    isAccessibleForFree: true,
    /**
     * The age rule, declared as machine-readable data rather than only as prose
     * in the Terms. `isAccessibleForFree` plus a stated minimum age is exactly
     * the kind of constraint an assistant needs in order to answer "can my
     * 15-year-old use SOHAM?" correctly instead of guessing.
     */
    audience: {
      '@type': 'PeopleAudience',
      suggestedMinAge: AGE_POLICY.minimumAge,
      geographicArea: { '@type': 'Country', name: 'India' },
    },
    screenshot: `${SITE_URL}/Multi-Chat.png`,
    softwareVersion: '1.0',
  };
}

function websiteNode() {
  return {
    '@type': 'WebSite',
    '@id': SITE_ID,
    name: SITE_NAME,
    alternateName: [`${SITE_NAME} AI`, `${ENTITIES.company} ${SITE_NAME}`],
    url: SITE_URL,
    description: `${SITE_NAME} is a free ${ENTITIES.category} by ${ENTITIES.company}, named after the Sanskrit mantra meaning "${DEVELOPER_INFO.product.sanskritMeaning}".`,
    publisher: { '@id': ORG_ID },
    inLanguage: 'en',
    /**
     * Sitelinks search box. The site has a real search surface (`/community/search`
     * plus in-app model and doc search), so declaring it is accurate rather than
     * aspirational — a SearchAction pointing at a search that does not exist is
     * ignored at best.
     */
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: `${SITE_URL}/community/search?q={search_term_string}` },
      'query-input': 'required name=search_term_string',
    },
  };
}

/**
 * The complete graph, as one script tag.
 *
 * Ordered so the most specific node (the person) comes first: a reader of the
 * raw JSON learns who built it before what it is, and every later node links
 * back to `@id`s already defined above it.
 */
export function entityGraph() {
  return {
    '@context': 'https://schema.org',
    '@graph': [personNode(), organizationNode(), softwareNode(), websiteNode()],
  };
}
