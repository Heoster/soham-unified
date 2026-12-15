import type { Metadata } from 'next';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  Check,
  GitBranch,
  Layers,
  Lightbulb,
  ListOrdered,
  Terminal,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/page-header';
import { formatContentDate } from '@/lib/content-dates';
import {
  BUILD_LAST_REVIEWED,
  BUILD_STEPS,
  FAILURES,
  ROUTE_COUNTS,
  STACK,
} from '@/lib/build-story';

export const metadata: Metadata = {
  title: 'How SOHAM Is Built | Stack, Process and Failure Log',
  description:
    'How SOHAM by CODEEX-AI is engineered: the stack and why each piece is there, the build steps in order, and the failures that shaped the code.',
  keywords: [
    'how SOHAM is built',
    'SOHAM architecture',
    'Next.js AI chat architecture',
    'AI app engineering',
    'SOHAM tech stack',
    'SOHAM failure log',
  ],
  alternates: { canonical: 'https://soham-ai.vercel.app/build' },
  openGraph: {
    title: 'How SOHAM Is Built | Stack, Process and Failure Log',
    description:
      'The stack, the build order, and every failure that changed the code — written down instead of hidden.',
    url: 'https://soham-ai.vercel.app/build',
    siteName: 'SOHAM',
    type: 'article',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'How SOHAM Is Built | Stack, Process and Failure Log',
    description: 'The stack, the build order, and the failures that shaped the code.',
  },
};

const buildSchema = {
  '@context': 'https://schema.org',
  '@type': 'TechArticle',
  headline: 'How SOHAM Is Built',
  description:
    'The stack, the build process and the failure log behind SOHAM by CODEEX-AI.',
  author: { '@type': 'Person', name: 'Heoster' },
  publisher: { '@type': 'Organization', name: 'CODEEX-AI' },
  dateModified: BUILD_LAST_REVIEWED,
  mainEntityOfPage: 'https://soham-ai.vercel.app/build',
};

function Section({
  id,
  icon: Icon,
  title,
  children,
}: {
  id: string;
  icon: typeof Layers;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24">
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-xl bg-primary/10 p-2 text-primary">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
      </div>
      {children}
    </section>
  );
}

export default function BuildPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(buildSchema) }}
      />
      <PageHeader backLink="/" backText="Back to Home" title="How SOHAM is built" />

      <main className="container mx-auto max-w-4xl px-4 py-8 md:px-6 md:py-12">
        {/* ── Intro ── */}
        <section className="mb-12 space-y-5">
          <Badge variant="secondary" className="px-4 py-1 text-xs uppercase tracking-[0.16em]">
            Engineering notes
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl md:text-5xl">
            How SOHAM is built
          </h1>
          <p className="max-w-3xl text-lg leading-relaxed text-muted-foreground">
            Most product pages describe what a thing does. This one describes how it is made —
            the stack and why each piece earned its place, the order the work actually happened
            in, and the failures that changed the code. The failures are included deliberately:
            a build log with no mistakes in it is not a build log.
          </p>

          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Pages', value: ROUTE_COUNTS.pages },
              { label: 'API routes', value: ROUTE_COUNTS.apiRoutes },
              { label: 'Build steps', value: BUILD_STEPS.length },
              { label: 'Logged failures', value: FAILURES.length },
            ].map(item => (
              <div key={item.label} className="rounded-xl border bg-muted/30 p-3 text-center">
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {item.label}
                </dt>
                <dd className="mt-0.5 text-2xl font-bold tabular-nums text-foreground">
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>

          <p className="text-xs text-muted-foreground">
            Reviewed {formatContentDate(BUILD_LAST_REVIEWED)} · counts read from the repository
          </p>
        </section>

        <div className="space-y-14">
          {/* ── Stack ── */}
          <Section id="stack" icon={Boxes} title="The stack, and why each piece is here">
            <p className="mb-6 max-w-3xl text-sm leading-7 text-muted-foreground">
              A dependency list is easy to produce and tells you nothing. What follows groups the
              stack by the job it does, and states the reason each piece is present — including
              what it would cost to remove.
            </p>

            <div className="space-y-5">
              {STACK.map(group => (
                <Card key={group.title}>
                  <CardHeader className="border-b bg-muted/20">
                    <CardTitle className="text-lg">{group.title}</CardTitle>
                    <p className="text-sm text-muted-foreground">{group.summary}</p>
                  </CardHeader>
                  <CardContent className="divide-y divide-border/60 p-0">
                    {group.items.map(item => (
                      <div key={item.name} className="p-4 sm:p-5">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <h4 className="font-semibold">{item.name}</h4>
                          <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                            {item.role}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-7 text-muted-foreground">
                          {item.why}
                        </p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              ))}
            </div>
          </Section>

          {/* ── Build order ── */}
          <Section id="process" icon={ListOrdered} title="How it was built, in order">
            <p className="mb-6 max-w-3xl text-sm leading-7 text-muted-foreground">
              The order matters as much as the steps. Almost every one of these was built before
              the thing that depended on it, which is why later features did not require a rewrite.
              Each step also names the part that was genuinely hard.
            </p>

            <ol className="relative space-y-5 border-l border-border/70 pl-6 sm:pl-8">
              {BUILD_STEPS.map(step => (
                <li key={step.step} className="relative">
                  <span className="absolute -left-[calc(1.5rem+1px)] flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border bg-background font-mono text-[10px] font-bold text-primary sm:-left-[calc(2rem+1px)]">
                    {step.step}
                  </span>
                  <div className="rounded-xl border bg-card/60 p-4">
                    <h3 className="font-semibold">{step.title}</h3>
                    <p className="mt-1.5 text-sm leading-7 text-muted-foreground">{step.detail}</p>
                    {step.hard && (
                      <p className="mt-2.5 flex gap-2 rounded-lg border-l-[3px] border-amber-500/60 bg-amber-500/[0.07] py-2 pl-2.5 pr-2 text-[13px] leading-6 text-amber-800 dark:text-amber-200">
                        <AlertTriangle className="mt-1 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          <strong className="font-semibold">The hard part: </strong>
                          {step.hard}
                        </span>
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </Section>

          {/* ── Failures ── */}
          <Section id="failures" icon={Terminal} title="What went wrong, and what fixed it">
            <p className="mb-6 max-w-3xl text-sm leading-7 text-muted-foreground">
              Every entry below is a real problem this codebase hit. Each one lists the symptom as
              it appeared, the actual cause, the fix, and the part worth remembering on a different
              project entirely.
            </p>

            <div className="space-y-4">
              {FAILURES.map((failure, index) => (
                <Card key={failure.title} className="overflow-hidden">
                  <CardHeader className="border-b bg-muted/20">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-destructive/10 font-mono text-[11px] font-bold text-destructive">
                        {index + 1}
                      </span>
                      <CardTitle className="text-base leading-snug">{failure.title}</CardTitle>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 pt-5 text-sm leading-7">
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Symptom
                      </span>
                      <p className="mt-0.5 text-foreground/90">{failure.symptom}</p>
                    </div>
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Cause
                      </span>
                      <p className="mt-0.5 text-foreground/90">{failure.cause}</p>
                    </div>
                    <div>
                      <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        Fix
                      </span>
                      <p className="mt-0.5 text-foreground/90">{failure.fix}</p>
                    </div>
                    <p className="flex gap-2 rounded-lg bg-primary/[0.06] p-3">
                      <Lightbulb
                        className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <span className="text-[13px] leading-6 text-foreground/85">
                        {failure.lesson}
                      </span>
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>
          </Section>

          {/* ── Verification ── */}
          <Section id="verification" icon={GitBranch} title="How changes are checked">
            <div className="rounded-xl border bg-muted/30 p-5">
              <p className="text-sm leading-7 text-muted-foreground">
                Before a change is considered finished it has to survive the same sequence:
                type-check, lint, and a full production build with no local environment file, so
                the build runs under the same conditions as the host. Feature behaviour is then
                exercised against a running production server — real status codes for real routes,
                not a reading of the code.
              </p>
              <p className="mt-3 text-sm leading-7 text-muted-foreground">
                Two limits are stated plainly rather than hidden. Some behaviour cannot be checked
                from a build log — a dialog that looks wrong, a tap target that is too small — so
                it is inspected in a browser instead. And a clean build on a developer machine
                says nothing about platform configuration, which is exactly how two consecutive
                deploy failures reached production.
              </p>
            </div>
          </Section>
        </div>

        {/* ── Footer ── */}
        <section className="mt-14 rounded-2xl border bg-muted/30 p-6 text-center">
          <h2 className="text-2xl font-bold">See what it actually does</h2>
          <p className="mx-auto mt-3 max-w-2xl text-sm text-muted-foreground">
            The{' '}
            <Link href="/features" className="font-medium text-foreground hover:underline">
              features page
            </Link>{' '}
            covers what SOHAM can do,{' '}
            <Link href="/blog" className="font-medium text-foreground hover:underline">
              the blog
            </Link>{' '}
            tracks what changed, and{' '}
            <Link href="/documentation" className="font-medium text-foreground hover:underline">
              the documentation
            </Link>{' '}
            explains how to use it.
          </p>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href="/features">
              <Button variant="outline">What SOHAM can do</Button>
            </Link>
            <Link href="/chat">
              <Button>
                Open SOHAM
                <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
