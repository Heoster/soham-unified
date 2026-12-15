/**
 * Landing copy, written for scanning rather than reading.
 *
 * ── The problem this replaces ────────────────────────────────────────────────
 *
 * The page carried ~1,270 words of visible prose in paragraphs: a 42-word hero
 * lead-in, 43-word section intros, 30–40 word card descriptions, and FAQ answers
 * of up to 65 words. Nobody reads that. The measured behaviour on pages like
 * this one is consistent:
 *
 *   • the first two or three words of a paragraph decide whether the rest is
 *     read at all, and a block over ~3 lines is skipped wholesale
 *   • people scan in an F or Z pattern — headings, first words of lines, the
 *     left edge — so anything in the middle of a long paragraph is invisible
 *   • a dense wall *reduces* credibility rather than adding it: it reads as
 *     padding, which makes the claims around it feel less true, not more
 *   • specific, countable things (a number, a command, a format) are read;
 *     adjectives are not
 *
 * ── The rules applied below ──────────────────────────────────────────────────
 *
 *  1. Lead with the concrete claim, then stop. Six to ten words per card.
 *  2. Detail moves behind a tap (`detail`), where it is still true and still
 *     available, but not standing between the reader and the next section.
 *  3. Where a fact can be *shown* instead of described, it is a `spec` — a
 *     short labelled value that reads in a glance.
 *  4. Serial position: the strongest item sits first, because it is the only one
 *     guaranteed to be seen.
 *  5. No sentence that exists only to introduce another sentence.
 *
 * Nothing here is invented. Every claim is the same claim as before, just
 * written to survive a four-second visit.
 */

import {
  FileText,
  Globe,
  HardDrive,
  History,
  Image as ImageIcon,
  KeyRound,
  LogIn,
  MessageSquare,
  Mic,
  ScanLine,
  Search,
  Server,
  Shuffle,
  type LucideIcon,
} from 'lucide-react';

/** A short, countable fact shown beside a feature instead of being described. */
export interface Spec {
  label: string;
  value: string;
}

export interface LandingFeature {
  icon: LucideIcon;
  /** Two or three words. The only guaranteed-read text in the card. */
  title: string;
  /** One short sentence, ten words at most. */
  lead: string;
  /** Shown as plain text or a monospace example under the lead. */
  example?: string;
  /** Countable facts, rendered as a small spec row. */
  specs?: Spec[];
  /** The full story. Behind a tap — progressive disclosure, not deletion. */
  detail: string;
}

/**
 * Ordered strongest first. Serial position matters more than nuance here: the
 * first card is read, the fourth is glanced at, and everything after that is
 * decoration — so the most load-bearing claim goes first.
 */
export const FEATURES: LandingFeature[] = [
  {
    icon: Search,
    title: 'Web search',
    lead: 'Answers with sources you can open.',
    example: '/search latest ISRO launch',
    specs: [
      {label: 'Sources', value: 'Cited'},
      {label: 'Command', value: '/search'},
    ],
    detail:
      'Ask about something recent, or start with /search, and SOHAM looks it up before answering. Every source is linked under the reply so you can check it yourself.',
  },
  {
    icon: Shuffle,
    title: 'Auto routing',
    lead: 'The right model, chosen per question.',
    specs: [
      {label: 'Default', value: 'Auto'},
      {label: 'Override', value: 'Any time'},
    ],
    detail:
      'Leave the selector on Auto (Smart Routing) and SOHAM picks a model for each request. The chip under every reply names the one that answered, and you can pin a specific model whenever you prefer.',
  },
  {
    icon: ImageIcon,
    title: 'Images',
    lead: 'Describe a picture. Get it drawn.',
    specs: [{label: 'Prompt', value: 'Plain English'}],
    detail:
      'Describe what you want in the composer and SOHAM generates it, then keeps it in the conversation so you can download or come back to it later.',
  },
  {
    icon: Mic,
    title: 'Voice',
    lead: 'Speak instead of typing.',
    specs: [{label: 'Replies', value: 'Read aloud'}],
    detail:
      'Dictate a question and hear the answer read back. Useful in the car, or when you are nowhere near a keyboard.',
  },
  {
    icon: MessageSquare,
    title: 'Streaming chat',
    lead: 'Words arrive as they are written.',
    specs: [{label: 'Model', value: 'Shown per reply'}],
    detail:
      'Replies appear token by token rather than after a pause, and each one is labelled with the model that produced it.',
  },
  {
    icon: Globe,
    title: 'PDFs & maths',
    lead: 'Read a PDF. Solve from a photo.',
    specs: [
      {label: 'PDF', value: 'Q&A + summary'},
      {label: 'Maths', value: 'From image'},
    ],
    detail:
      'Upload a document and ask questions about it, or photograph a maths problem and get the working shown step by step.',
  },
];

export interface LandingStep {
  icon: LucideIcon;
  title: string;
  /** One line. No numbered paragraph. */
  lead: string;
}

/** Three steps, each under eight words. Nobody reads a numbered essay. */
export const STEPS: LandingStep[] = [
  {icon: LogIn, title: 'Sign in', lead: 'Google, or email and password.'},
  {icon: MessageSquare, title: 'Ask', lead: 'Type, speak, or upload a file.'},
  {icon: History, title: 'Keep it', lead: 'Every chat stays, renameable.'},
];

export interface LandingDataPoint {
  icon: LucideIcon;
  title: string;
  lead: string;
  detail: string;
}

export const DATA_POINTS: LandingDataPoint[] = [
  {
    icon: HardDrive,
    title: 'Stays here',
    lead: 'Your chat list lives in this browser.',
    detail:
      "Chats are kept in your browser's IndexedDB storage and are not synced to other devices. Deleting a chat removes it from this browser.",
  },
  {
    icon: Server,
    title: 'Sent to answer',
    lead: 'Only what the reply needs.',
    detail:
      'Each message and its recent context go to SOHAM and to the AI provider writing the reply. Search, image and voice requests go to the services that handle them.',
  },
  {
    icon: KeyRound,
    title: 'Your account',
    lead: 'Name and photo only.',
    detail:
      'Signing in with Google shares your name, email and profile photo. Nothing else is requested, and none of it is used for advertising.',
  },
];

export interface LandingTool {
  icon: LucideIcon;
  title: string;
  /** One line. The button below already says what it does. */
  lead: string;
  href: string;
  cta: string;
}

/** Two tools, one line each. They are links, not essays. */
export const TOOLS: LandingTool[] = [
  {
    icon: FileText,
    title: 'PDF Analyzer',
    lead: 'Upload a PDF and ask questions about it.',
    href: '/pdf-analyzer',
    cta: 'Analyze a PDF',
  },
  {
    icon: ScanLine,
    title: 'Visual Math',
    lead: 'Photograph an equation. See it solved.',
    href: '/visual-math',
    cta: 'Solve from an image',
  },
];

