---
name: mcelreavey-site-rescue
description: Turn an outdated local business website into a DevHub task that is ready to build, plus (when built) a live preview on mcelreavey.com and an outreach email draft in John's voice. Use when a prospect site is handed over, or when asked to rescue, rebuild or modernise a small business site for mcelreavey.com.
metadata:
  short-description: Prospect site → ready task → live preview + outreach draft
---

# McElreavey Site Rescue

Two phases, deliberately separate:

- **Intake** turns one prospect payload into one DevHub task that is ready to
  run. The finder (Grok Bot) calls this over the DevHub MCP. It never builds
  unless the payload says so.
- **Build** runs when the task is launched on Auto with **Push straight to
  main**. It builds a bespoke one-page site for the business in
  `mcelreavey-v2` at `/sites/<slug>` and drafts the outreach email into the task
  note. After automatic review and QA pass, DevHub commits it, pushes to `main`
  and marks the task Done. Vercel deploys `main` to production. No PR or human
  review approval is needed for this pre-approved publication.

Intake qualifies the lead. Build researches the business beyond that payload,
preserves its useful content and functions, and records the evidence. The payload
is a starting point, not a complete specification.

For Grok's finder instructions, use [grok-finder-prompt.md](grok-finder-prompt.md).

## Every site is bespoke

There is no template, on purpose. Each prospect gets its own page, designed to
feel like *their* business on a good day: their colours, their logo, their
words, their kind of customer. A plumber in Carryduff and a café in Portrush
should not look like siblings.

- Match their existing theme where they have one: colours, fonts, logo and
  imagery from their own site. Where their site has no real identity, design
  one that suits the trade and the town.
- Reuse their own words, prices and hours. Do not invent services.
- One page, done well. No CMS, no new dependencies, nothing shared between
  prospects. Do not extract "reusable prospect components": that is a template
  by the back door.
- Give every existing service, trust signal, contact route and useful function
  a destination in the rebuild. Record genuinely deferred work and why; existing
  content is part of the refresh, not automatically a paid extra.

---

# Phase 1: Intake

Intake must work for a remote client with no filesystem or shell. Use the
DevHub MCP tools, or the same operations over HTTP on `http://127.0.0.1:1337`.
Both run the same code. HTTP writes must send
`Origin: http://127.0.0.1:1337` and `Content-Type: application/json`.

| Step         | MCP tool        | HTTP                                                                                  |
| ------------ | --------------- | ------------------------------------------------------------------------------------- |
| Read skill   | `skills_read`   | `GET /api/skills/mcelreavey-site-rescue` → `content`                                  |
| Dedupe       | `tasks_history` | `GET /api/tasks/history?query=<domain>` → `matches: [{ date, task }]`                 |
| Create task  | `tasks_create`  | `POST /api/tasks` `{ text, withNote: true, links }` → task with `id`, `notePath`      |
| Read note    | `notes_read`    | `GET /api/notes/<notePath>` → `revision`                                              |
| Append note  | `notes_append`  | `PATCH /api/notes/<notePath>` `{ append: "<markdown>", expectedRevision }` |

`autoLaunch` also starts Auto: `storyboard_start_auto`, or `POST /api/storyboard/orchestrate` (see 1.7).

## 1.0 Finding prospects

Look in Northern Ireland first, then the rest of the UK, then the Republic of
Ireland. Small towns beat cities: fewer agencies have reached them.

Good places to look: Google Maps for "<trade> <town>" (open the website link
on listings with recent reviews), local directories (Yell, TradesMap,
LocallyIrish, Golden Pages, Checkatrade), and town Facebook groups.
Trades and services with prices and hours (plumbers, electricians, garages,
hairdressers, cafes, B&Bs, vets) make the best previews.

A prospect qualifies only if all four hold:

1. **Outdated or broken on a phone.** 2-4 defects someone could screenshot: no
   viewport meta tag, fixed-width layout, text off screen, HTTP with no HTTPS
   redirect, a dead form, an old footer year, builder placeholder text.
   "Looks dated" is not a defect.
2. **Still trading.** Recent dated Google reviews, an active Facebook page, or
   a directory listing updated in the last few months. Say what you found and
   how recent it is.
3. **A published email** on their site or Google listing. Record where. Never
   guess one from the domain. For site leads, no email means no prospect.
   Request leads may omit it (see 1.0a).
4. **Small, independent and local.** Not a chain, franchise or agency build,
   and not a recent Wix, Squarespace, Duda or WordPress theme.

Also check Companies House (or the CRO in the Republic). If it is a limited
company, put the registered name in `notes`. Skip sites that do not load;
say so in the report.

The four checks above are for **site leads**. Request leads follow 1.0a and
do not need a broken site.

## 1.0a Daily batch, size and packages

Each weekday, file **15 site leads**: 5 small, 5 medium and 5 large. Tag every
lead by size and rank it by how likely the owner is to accept, with a one-line
reason. Signals that raise likelihood: owner-run and still active with recent
dated reviews; the site is clearly broken; no current agency; the owner's name
is findable. Use short bands (`high` / `medium` / `low`), not a score. Never
lower the four-check bar to fill a band. If a size band is short, report the
shortfall and file only the leads that qualify.

Default package mapping, taken from `mcelreavey-v2` `src/lib/pricing.ts`. Do
not use the blog's old market ranges.

| Size | Typical business | Package | Price |
| ---- | ---------------- | ------- | ----- |
| small | 1–5 staff, few pages | Website Refresh | £395 one-off + £39/month |
| medium | 6–25 staff, multi-service or several towns | Local Lead Engine | £495 one-off + £59/month |
| large | 25+ staff or multi-location, still independent | Growth & Automation | £795 one-off + £99/month, only when its automation scope fits |

Booking sites, shops and bigger custom builds are **quoted separately**. Never
derive those prices from a package. **Website Care** is included in every tier
and is billed at that package's own monthly rate (£39, £59 or £99), not a flat
£39.

### Request leads

On top of the 15, also file public posts from people asking for a website or
web work, each as its own task, tagged Request lead. Capture who asked, what
they asked for, the post URL and date, the location, and any published email
or site. Email is optional and never invented. Do not contact the poster.

## 1.1 The payload

```json
{
  "domain": "exampleplumbing.co.uk",
  "businessName": "Example Plumbing & Heating Ltd",
  "trade": "plumber",
  "town": "Ballymena",
  "size": "small",
  "recommendedPackage": "refresh",
  "likelihood": "high",
  "likelihoodReason": "Owner-run, no mobile layout, no current agency, 8 reviews in the last 3 months.",
  "leadType": "site",
  "contact": {
    "name": "Pat",
    "email": "info@exampleplumbing.co.uk",
    "phone": "028 0000 0000",
    "source": "contact page footer"
  },
  "currentSiteNotes": [
    "No mobile layout, service list runs off the screen on a phone",
    "Loads over HTTP with no certificate",
    "Footer copyright says 2014"
  ],
  "services": [{ "name": "Boiler repair", "price": "From £80" }],
  "hours": [{ "day": "Mon-Fri", "hours": "8am-6pm" }],
  "address": "12 Example Street, Ballymena",
  "evidence": "8 Google reviews in the last 3 months; Facebook posted last week",
  "notes": "Owner active on Facebook, site is dead.",
  "autoLaunch": false
}
```

| Field                            | Required | Rule                                                                 |
| -------------------------------- | -------- | -------------------------------------------------------------------- |
| `domain`                         | yes      | Bare host, no scheme or `www.`. The dedupe key.                      |
| `businessName`                   | yes      | Exactly as the business writes it, including `Ltd` if they use it.  |
| `trade`                          | yes      | One lowercase noun: plumber, hairdresser, dentist, cafe, garage.     |
| `town`                           | yes      | The town they serve, not the county.                                 |
| `size`                           | yes      | `small`, `medium` or `large`.                                        |
| `recommendedPackage`             | yes      | `refresh`, `local`, `automation` or `quoted-separately`. Follow 1.0a. |
| `likelihood`                     | yes      | Short band: `high`, `medium` or `low`.                               |
| `likelihoodReason`               | yes      | One line saying why.                                                 |
| `leadType`                       | yes      | `site` or `request`.                                                 |
| `contact.email`                  | site only | Published on their site or Google listing. Never guessed.           |
| `contact.source`                 | if email | Where the email was found.                                           |
| `currentSiteNotes`               | site only | 2-4 concrete defects someone could screenshot. No opinions.         |
| `contact.name` / `contact.phone` | no       | First name is enough.                                                |
| `services` / `hours` / `address` | no       | Copied from their site. Prices verbatim.                             |
| `evidence`                       | no       | Why we think they are still trading.                                 |
| `notes`                          | no       | Anything that changes the pitch.                                     |
| `postUrl` / `postDate` / `requestSummary` | request only | The public post, its date, and what they asked for.        |
| `autoLaunch`                     | no       | Default `false`. `true` only when John has said to build.            |

For request leads, `businessName` is who asked, `town` is their location, and
`domain` is their published site if they have one. Do not invent a domain.

Missing a required field? Stop and report which. Never fill one in to pass
validation: a half-right rebuild is worse than none.

Grok supplies the basic lead details and qualification evidence. It can leave
services, hours, address and social links for the build researcher. Do not make
the finder perform the full audit described in Phase 2.

## 1.2 Dedupe

One task per website, ever. Request leads are also deduped by post URL.

Call `tasks_history` with `query: "<domain>"` (HTTP:
`GET /api/tasks/history?query=<domain>`). For a request lead, run it again with
the post URL (and the bare domain if they also published a site). It searches
task text, ids, Jira keys and links across every day. Any entry in `matches`,
open, done or abandoned, means skip and report the existing task id. Abandoned
means John or the owner already said no; do not re-file it.

## 1.3 Profile

These tasks belong in John's **personal** profile. DevHub files into whichever
profile the machine has active, and MCP cannot choose or read it.

- With shell access, check first: `$DEVHUB_PROFILE`, else
  `~/.config/devhub/profile.json` `active`. Not `personal`? Stop and report it.
  Never switch the profile yourself; it is machine-wide.
- Without shell access (Grok Bot), you cannot check. Proceed, and say in your
  report that the task went to the machine's active profile.

## 1.4 Slug

`<business>-<town>`, lowercase kebab case, letters, digits and hyphens only,
at most 60 characters. Drop `ltd`, `limited`, `&` and `and`.
`Example Plumbing & Heating Ltd` in Ballymena → `example-plumbing-heating-ballymena`.

The slug is the preview URL the owner sees, so it names them, not their trade.
Site leads only. Request leads do not need a slug until there is a site to rebuild.

## 1.5 Create the task

Call `tasks_create` (HTTP: `POST /api/tasks`):

- `text`: for a site lead, `Rebuild <businessName> (<town>) — <domain> [<size>]`
  (the domain is what dedupe searches for, so it must be in the text). For a
  request lead, `Request lead: <who> (<location>) — <postUrl or domain>`
- `withNote`: `true`
- `links`:

  ```json
  [{ "kind": "repo", "id": "mcelreavey-v2", "label": "mcelreavey-v2", "href": "/repos/mcelreavey-v2" }]
  ```

  The id is the local checkout name, not `owner/repo`. Implement refuses a task
  with no repo link.

Not a draft: DevHub will not implement a draft.

## 1.6 Write the note

`tasks_create` returns a `notePath`, and `withNote` has already created the
note. Call `notes_append` on it with this, filled in. Over HTTP, first
`GET /api/notes/<notePath>` for its `revision`, then
`PATCH /api/notes/<notePath>` with `{ "append": "<markdown>", "expectedRevision": "<revision>" }`.
A 409 means the note changed: read it again and retry once. Keep the headings exactly; the build run and anyone reading the
draft later rely on them.

````markdown
# Rebuild <businessName> (<town>)

**Domain:** http://<domain>
**Contact:** <name or "unknown"> <email> (<contact.source>), <phone>
**Size:** <small|medium|large>
**Recommended package:** <Website Refresh|Local Lead Engine|Growth & Automation|quoted separately> — <exact price, e.g. £395 one-off + £39/month, or "quoted separately">
**Likelihood:** <high|medium|low> — <likelihoodReason>
**Lead type:** <site|request>
**Post:** <postUrl> (<postDate>) — request leads only
**Preview (once shipped):** https://www.mcelreavey.com/sites/<slug>
**Code:** `src/app/sites/<slug>/` and `public/sites/<slug>/` in `mcelreavey-v2`

## Why

<currentSiteNotes as a short paragraph, plus evidence they are still trading>

## Plan

Run the `mcelreavey-site-rescue` skill, build phase: a bespoke one-page site
for this business that matches their existing branding. No shared template.

- Launch on Auto with **When it's done: Push straight to main**. DevHub commits
  and pushes to `main` itself once automatic review and QA pass, then marks the
  task Done. Publication is pre-approved; no PR or human review gate. Leave
  commits and pushes to DevHub.
- The change stays inside `src/app/sites/<slug>/` and `public/sites/<slug>/`.
  Anything else (the shared `sites/layout.tsx`, John's pages, pricing) is out of
  scope: note it under Outreach → Risks and leave it for John.
- Research the whole business site and its identifiable public social profiles.
  Follow the skill's research-and-coverage checklist; the payload is only the lead.
  Save the source inventory and map every useful item to the finished preview.
- Follow the skill's offer/handover and local-search checklists. Save domain/code
  ownership, edit/support limits, verified service areas and own-domain launch
  dependencies. Price larger builds and optional systems only from the current offer.

## Acceptance criteria

- `/sites/<slug>` renders a bespoke page in the business's own colours, logo
  and voice, with click-to-call, services (prices verbatim) and hours
- Every service page, accreditation/logo, contact route, map, policy and useful
  interaction is accounted for in the saved coverage inventory; service detail
  survives the move to one page
- Public social profiles are checked for current business facts and usable
  business-owned media, or the access/matching gap is recorded
- Broken original media and functions have working replacements or a recorded
  reason to defer; stock imagery has source/licence records and email disclosure
- Looks right at 375px and on desktop; no horizontal scroll
- Content names verified services, coverage and qualifications; mobile/performance
  evidence and rendered metadata/schema checks distinguish preview from launch
- The shared preview ribbon, price panel and `noindex` are present (they come
  from `src/app/sites/layout.tsx`; the page sets no `robots` metadata)
- `npm run lint`, `npx tsc --noEmit` and `npm run build` pass
- `## Outreach` below includes the email and short contact draft, current pricing,
  edit/care limits, domain/code ownership, future extras and risks
- `## Ownership and launch readiness` records checked evidence and pending
  account, cancellation, handover, care and own-domain local-search setup
- Nothing is sent to the business

## Payload

```json
<the full payload, verbatim>
```

## Outreach

_Filled in by the build run._
````

## 1.7 Launch, or leave it

Launching spends real time and publishes under John's domain, so it is opt-in.

- `autoLaunch` absent or `false`: stop. Report the task id. John launches it
  from the board: **Implement with Agent… → Run on auto → When it's done: Push
  straight to main** (remembered per repo after the first time).
- `autoLaunch: true`: start it on Auto with a direct push. MCP:
  `storyboard_start_auto` with `taskId`, `taskDate` and `pushToMain: true`.
  HTTP: `POST /api/storyboard/orchestrate`
  `{ "action": "start", "taskId", "taskDate", "idempotencyKey": "<random 32 hex>", "pushToMain": true, "pauseAfterPlan": false }`.

Then stop. Intake is done either way.

---

# Phase 2: Build

Runs in `mcelreavey-v2` on Auto. Read the task note first. Work happens in the
checkout DevHub gives you; leave everything uncommitted, because DevHub commits
and pushes to `main` after review and QA pass. If the launch was not a direct
push (DevHub's prompt mentions a PR), follow DevHub's prompt, not this note.

If `main` advances, DevHub rebases cleanly and repeats review/QA on the updated
tree before pushing. Conflicts abort the rebase and preserve the local commit;
repeated branch movement has a bounded retry. Report those real blockers in
the task rather than treating the Review phase label as a request for approval.

## 2.1 Study the real site

Read and follow [research-and-coverage.md](research-and-coverage.md) before
designing. Audit the full navigation, footer, sitemap and linked service/policy
pages, then inspect identifiable public Facebook/Instagram profiles. Save a
dated source inventory, asset provenance and a source-to-preview coverage table
in the task note. Record unavailable sources honestly.

Research owns the detail: services, prices, accreditations and badge assets,
policies, contact/complaints, locations, maps, media and interactions. Verify
Grok's observations and conflicting facts instead of treating either as settled.
The research is complete when every relevant source item has a destination or
an explicit, justified disposition. A homepage summary is not that audit.

Also follow [offer-and-handover.md](offer-and-handover.md) and
[local-search-and-automation.md](local-search-and-automation.md). The offer sells
useful websites and technical systems, with bounded support and client ownership.
Keep business-specific content and basic local-search setup in the refresh;
scope optional automation separately rather than promising a marketing retainer.

## 2.2 Build the page

Everything lives in two folders:

```
src/app/sites/<slug>/page.tsx          the page (a server component)
src/app/sites/<slug>/_components/...   anything the page needs (optional)
public/sites/<slug>/...                their logo and photos, copied locally
```

Rules:

- **Bespoke.** Design it for this business. Start from their colours, logo and
  type; where they have no real brand, pick one that suits the trade and town.
  Don't copy another prospect's folder or import from it.
- **Own the whole screen.** The page sets its own background and text colours
  on its outermost element. Don't rely on the main site's theme tokens
  (`bg-background`, `text-foreground`); the visitor's dark mode would leak in.
  Fonts: `next/font/google` for their font or the nearest match.
- **One page:** clear navigation, header/logo/call button, hero in their voice,
  detailed services and prices, trust badges, hours, location, contact and
  complaints/policies where applicable. Use service anchors or accessible tabs
  and disclosures to retain useful depth. Mobile first. `tel:` and `mailto:` work.
- **Restore function:** replace broken maps with an accurate map/directions,
  and dated or broken media with a useful local image or authored explanation.
  Interactive diagrams need keyboard controls, a static fallback, finite or
  user-controlled motion and reduced-motion support.
- **Imagery:** prefer their usable photographs. Licensed stock can improve a
  hero or gallery when the business has no suitable pictures. Follow the asset
  rules in the research checklist; use a carousel only when several worthwhile
  images justify it, with labelled controls and no forced autoplay.
- **Metadata:** export `metadata` with a `title` and `description` only. Never
  set `robots`; the shared layout makes every preview `noindex`.
- **Don't touch** `src/app/sites/layout.tsx` (ribbon, price panel, noindex),
  the main site, or pricing.
- **No inventions:** no made-up testimonials, reviews, accreditations, staff,
  completed projects or business facts. Stock stays visibly illustrative.
  No new dependencies. Images use `next/image` with local files.

## 2.3 Check it

```bash
npm run lint
npx tsc --noEmit
npm run build
```

All three must pass. Serve the actual route and inspect phone, intermediate
and desktop widths, light/dark host themes and reduced motion. Follow
[research-and-coverage.md](research-and-coverage.md)'s completion checks against
the source inventory, including badges, service detail, policies, maps and media.
Exercise each control; HTTP 200 alone does not prove an iframe, form or animation
works. Check the shared ribbon/price/noindex and horizontal overflow. Save
phone/desktop screenshots and the tested commit or tree in the handoff.
Save the local-search checklist's rendered metadata/schema and mobile-performance
evidence, including inherited metadata or checks still pending own-domain launch.

## 2.4 Draft the outreach

Load `my-voice` (`full-voice`), then follow [outreach-email.md](outreach-email.md).

The preview URL goes live when DevHub pushes after review:
`https://www.mcelreavey.com/sites/<slug>`.

**Pricing and scope** come from `src/lib/pricing.ts` and
`src/app/terms/page.tsx`; read both every run. Use the current care-plan name,
allowances, exclusions and ownership policy, not a remembered price or promise.

- Default to the **Website Refresh** package: it is exactly what the preview
  is, a one-page rebuild.
- Several source pages can become detailed sections in the refresh. Offer a
  larger build only when separate pages add useful scope, at the current
  published price or as a separate written quote when no fixed price exists.
- The monthly care plan starts with the build; always quote it alongside the
  one-off price and explain its bounded minor-content allowance.
- Read the current optional-work list. Larger sites, service-area pages,
  profile/review work, calculators and messaging need their own agreed scope
  unless explicitly included. Never resurrect old add-on prices or offer logo design.

**Known conflicts.** The outreach draft should quote the recommended package's
real one-off and monthly price and name the care plan **Website Care**. Local
Lead Engine and Growth & Automation include extra pages, profile/review work
and automations that this build's one-page preview does not cover. Flag that
gap under Risks; do not silently default every email to Website Refresh or a
flat £39 care price.

**Who it goes to:** `contact.email`, greeting by first name if known.

**Contact check.** Check current recipient/consent requirements before calling
a draft ready to send. Record business status, address source and any unresolved
consent concern under Risks. Keep a held draft held; do not route around it by
switching to a contact form, SMS or WhatsApp. Nothing is sent by this workflow.

## 2.5 Hand back

Replace the `_Filled in by the build run._` line under `## Outreach` in the
task note (`notes_read`, then `notes_write` the whole note):

```markdown
## Outreach

**Preview:** https://www.mcelreavey.com/sites/<slug>
**To:** <name> <email> (found: <contact.source>)
**Phone:** <phone>
**Subject:** <subject>

<email body, ready to paste>

### Short contact message

<short draft with the same price, care limit, ownership and stock disclosure>

### Pricing

- Website Refresh: £<price> one-off (<days>)
- <current care name>: £<price>/month, starts at launch
- Included edits: <pre-launch round and monthly allowance>
- Larger builds / optional systems: <current price or quoted separately>

### Future extras

- <relevant technical idea>: <current published price or quoted separately>

### What changed

- <what the new site does that theirs doesn't, each under ~12 words>

### Risks

- <unverified facts, PECR flag, anything out of scope>
```

Then finish and leave the rest to DevHub. Do not send the email, mark the task
done, or contact the business by any route.

Also save `## Research and coverage` with the source inventory, coverage table,
social findings and asset provenance. Where stock is used, the email itself
must offer to replace the sample photographs with the owner's own pictures.
Save `## Ownership and launch readiness` using the offer/handover checklist.
Read back the saved sections to confirm the messages and evidence are complete;
do not put long drafts in a short decision/point-of-interest field that truncates.

## Reading the draft later

The note is the record. To get the email, read the task note and quote its
`## Outreach` section; never rewrite it from memory.

## Courtesy and takedown

- Previews stay `noindex` and out of `robots.txt` and the sitemap, through the
  shared `src/app/sites/layout.tsx`. A rebuild must never outrank the
  business's real site. Do not change that.
- Keep the preview ribbon until the owner has paid.
- Reuse public business content and appropriately licensed illustrative assets
  under the research checklist. Keep personal social posts and private content out.
- Never imply an existing relationship with the business.
- If the owner asks for it to come down, delete `src/app/sites/<slug>/` and
  `public/sites/<slug>/`, push to `main`, confirm the URL 404s, and record that
  in the task.
