# 65 · Sign-in flows and the public site (Wave 5 design)

## What we built

- **Split auth layout**: [app/login/auth-layout.tsx](../app/login/auth-layout.tsx) (`AuthLayout {back, children}`) is used by
  /login (both the sign-in and reset views), /login/sso, /login/mfa, /signup and /reset-password. On desktop (≥1025px)
  a rounded, sticky brand panel sits on the left. It has an aurora + line-grid background, an eyebrow, a `GradientText` headline,
  three value points that are true today, a small illustrative answer card in a `GlowBorder` and the connector logos
  (`SourceLogo`, plus "+N more", where N is counted from the Sources catalog). The form column on the right is left-aligned
  and has no card chrome. Phones keep the centred column on a soft aurora. Forms, CAPTCHA (Turnstile) and every API
  call are unchanged. Styles are in [app/login/login.css](../app/login/login.css) (split section at the end).
- **Landing** ([app/page.tsx](../app/page.tsx)): new hero (aurora, gradient headline, trial facts from `lib/billing/plans`,
  [ProductPreview](../components/landing/ProductPreview.tsx), an Ask Noviant screen built from app pieces in a
  `GlowBorder`), [IntegrationSection](../components/landing/IntegrationSection.tsx) (every connector, grouped by
  category, in SpotlightCards), a bento [FeaturesSection](../components/landing/FeaturesSection.tsx),
  [HowItWorksSection](../components/landing/HowItWorksSection.tsx), new
  [SecuritySection](../components/landing/SecuritySection.tsx) and [PricingTeaser](../components/landing/PricingTeaser.tsx),
  and [CTASection](../components/landing/CTASection.tsx). Marketing CSS is in
  [components/landing/landing.css](../components/landing/landing.css).
- Pricing and inner pages: an aurora header band, semibold titles, and a gradient phrase on /pricing. About and changelog now
  describe what has shipped.

## Decisions

- **Connectors come from the app catalog** (`app/dashboard/sources/components/catalog.ts`): `site.ts` and
  [connectors.tsx](../components/landing/connectors.tsx) read it, so the site cannot claim a tool the app can't
  connect, and it picks up new ones automatically. Tools with no logo file use monochrome `react-icons/si` marks on the
  standard white `.ui-source-logo` tile. The Microsoft tools fall back to SourceLogo's neutral glyph and imitate no logo.
- **Honesty**: every security claim was checked against learning/23, 24 and 25. The section ends with a "Not yet" note:
  no SOC 2, no choice of data region, no on-premise deployment. The illustrations carry "names are examples" captions.
  No customer logos, testimonials or invented metrics.
- **Brand neutral**: no hex and no colour words in components or CSS. Everything uses `--brand*`, `--accent-*` and `--well-accent`, so the
  violet rebrand (brand.config.ts → app/theme.css) needed no changes here.
- Removed unused `ProblemSection`, `Hero3D` and `HeroProductStack`.

## Gotchas

- Tailwind responsive `sm:text-4xl` also sets line-height and beats a base `leading-[1.1]`. Wrapped headings then
  overlapped (the CTA did). Use arbitrary sizes (`sm:text-[36px]`) for headings with custom leading.
- `.ui-source-logo` already paints a white tile. Overriding its background made Notion and GitHub invisible in dark mode.
- A flex child holding `truncate` rows needs `min-w-0` on every flex ancestor, or the bento cards overflow at 390px.
- `whileInView` reveals stay hidden in full-page screenshots unless the script scrolls the page first.

## How to test it

- Logged out: a Playwright context against :3200 for `/`, `/login`, `/signup`, `/reset-password`, `/login/sso`,
  `/pricing`, `/privacy` at 1440 and 390, `colorScheme` light/dark.
- `node scripts/qa/shot.js /dashboard out.png` still signs in through the restyled form.

## Still open

- `lib/billing/plans.ts` `INCLUDED_IN_EVERY_PLAN` still says "Notion, Google Drive, Gmail, GitHub, Slack and Linear"
  (21 connectors are live). It is shown on /pricing, and its owner should update it.
- The `GLYPH` comment in `components/ui/source-logo.tsx` still calls those tools "planned".
