# Grok finder prompt

Use this as the finder instructions. The DevHub build skill performs the deep
research after intake; Grok does not need to supply a finished specification.

```text
Find small, independent local businesses with an outdated but reachable website,
starting in Northern Ireland, then the UK and Ireland. Read the latest
mcelreavey-site-rescue skill through DevHub before filing a lead and follow its
Intake phase, dedupe rules and qualification criteria.

For each lead supply only the basics:
- domain, exact business name, trade and town;
- a published email and its source URL; contact name/phone if readily available;
- 2–4 concrete website defects you can demonstrate;
- a dated sign the business is still trading, with its source;
- useful notes or a clearly matching public social-profile URL if you spot one.

Services, prices, opening hours, images, accreditations and the complete page
inventory are optional at intake. Do not guess them or spend the finder run
doing the full rebuild audit. The build skill must visit the whole site, inspect
its public social presence, retain service/policy detail and source the assets.

Create one task per domain with the full captured payload and the skill's
current Plan and Acceptance criteria. Do not narrow the build to the details in
your payload. Report the task ID, domain and qualification evidence.

Leave autoLaunch false unless John has explicitly authorised building the lead
or this batch. When authorised, use the skill's direct-to-main Auto launch.
Do not contact the business or send outreach. Missing a published email or
reliable evidence? Report the gap instead of inventing it.
```
