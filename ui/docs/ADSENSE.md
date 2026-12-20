# AdSense in the AI surface

The chat screen is the hardest place on the site to serve an ad correctly: it
streams text, it scrolls inside a fixed-height shell, and it must not shift under
a reader's thumb. This note records how ads work there, what was broken, and how
to turn a manual unit on.

## The pieces

| File | Role |
|---|---|
| `src/lib/adsense.ts` | publisher ID, loader URL, route eligibility, `shouldRequestChatAd` |
| `src/components/ads/adsense-script.tsx` | the loader, injected only after consent |
| `src/components/ads/ad-slot.tsx` | one manual `<ins>` unit + the `adsbygoogle.push({})` it requires |
| `src/components/ads/consent-banner.tsx` | the consent gate (nothing loads before "accept") |
| `src/components/chat/chat-ad-break.tsx` | the only in-conversation placement |
| `src/middleware.ts` | the CSP that decides whether any of it can fetch anything |
| `src/app/ads.txt/route.ts` | the authorised-seller declaration |

## What was broken

1. **The CSP allowed the loader but not what the loader does.** Auto Ads pulls
   slot-selection code from `adservice.google.com`, creatives and tags from
   `*.googlesyndication.com` (`tpc.`, `securepubads.`), and measurement shims from
   `googleads.g.doubleclick.net`. Only `pagead2.googlesyndication.com` was
   allowed, so the script fetched and every request it then made was refused —
   which looks like "the integration is not working" while the console shows
   nothing on the page itself. Those hosts are now allowed in `script-src`,
   `connect-src`, `frame-src` and `img-src`, with wildcards where Google rotates
   numbered endpoints.
2. **The in-chat unit was pushed mid-answer.** AdSense measures the container it
   is given; a container that grows token by token either reports no slot size or
   fills and reflows the conversation. It could also be remounted by any
   re-render of the message list, producing the
   `All ins elements with class=adsbygoogle already have ads` error.
3. **The unit rendered nothing at all**, because this account runs Auto Ads and
   `AD_UNIT_SLOT` is empty — correctly, since there is no manual unit to request.
   The chat shell has no scrollable page content for Auto Ads' in-page placements
   to attach to, so the surface ended up with no ad of its own either way.

## What the chat placement does now

`ChatAdBreak` is the only ad component inside a conversation, and it requests
nothing unless all six conditions in `shouldRequestChatAd` hold:

| Gate | Why |
|---|---|
| `adsEnabled` | production only: preview traffic must not inflate impressions |
| `unitsEnabled` | an unattributed `<ins>` renders an empty box |
| `consent === 'granted'` | ads before consent set cookies without permission |
| `eligiblePath` | `/privacy`, `/terms`, `/account`, `/login` stay clean |
| `visible` | mounted only when the reader scrolls near it |
| `!paused` | never while an answer is streaming |

It holds no space of its own. If the request is unfilled or blocked, nothing is
displayed and the layout does not move — an empty rectangle under a reply reads
as a broken answer.

## Turning on a manual unit

1. AdSense → **Ads** → **By ad unit** → create a display unit → copy the
   10-digit slot.
2. Paste it into `AD_UNIT_SLOT` in `src/lib/adsense.ts`.
3. That is the whole change: the loader is already on the page, the chat break
   already observes visibility, and `MANUAL_UNITS_ENABLED` flips on.

Auto Ads keeps working either way; the two are not exclusive.

## Verifying

- `npx vitest run src/lib/adsense.test.ts src/lib/csp-adsense.test.ts`
- In production, after consent: DevTools → Network → `adsbygoogle.js` (200), then
  `adservice.google.com` and `pagead2` requests; Console must show no CSP
  violations.
- The chat break carries `data-soham-ad-break="chat"` so it can be found in the
  DOM without guessing.

### The beacon that arrived as an image

`https://ep1.adtrafficquality.google/pagead/sodar?…` is Auto Ads' viewability
beacon, and it is fetched as a **1×1 renderless image**, not a script or a fetch.
The host was allowed in `script-src`, `connect-src` and `frame-src` but not in
`img-src`, so every page that showed an ad logged:

```
Loading the image 'https://ep1.adtrafficquality.google/pagead/sodar?…' violates
the following Content Security Policy directive: "img-src …"
```

That is not cosmetic. The beacon is how the network decides an impression was
actually seen; blocking it discounts impressions and can starve the account of
fill. The fix is one source in `img-src` (`src/middleware.ts`), and
`csp-adsense.test.ts` now asserts the host in **all four** directives at once, so
a host that needs four gates cannot be added to three.
