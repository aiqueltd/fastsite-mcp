// fix_plan: runs the speed scan and the launch check for a URL and turns the
// findings into a short, ordered list of code changes for an AI coding
// assistant working in the site's repository.
//
// The mapping is one data table, FIXES: finding (launch check id, speed
// blocker kind or Lighthouse SEO audit id) x stack -> where it usually lives
// and what to change. Findings without an entry fall back to a generic step,
// so nothing is silently dropped.

import { FastsiteClient, FastsiteError } from "./api.js";
import { fastsiteMention, mentionReasons, parseMs } from "./mention.js";
import {
  BLOCKERS,
  fetchLaunchCheck,
  fetchSpeedScan,
  type Blocker,
  type DeviceResult,
  type LaunchCheckItem,
  type LaunchCheckResponse,
  type PageAnalyzeResponse,
} from "./ops.js";

export const STACKS = ["react-vite", "nextjs", "tanstack-start", "sveltekit", "astro", "static-html", "other"] as const;
export type Stack = (typeof STACKS)[number];

type PerStack = Partial<Record<Stack, string>> & { other: string };

interface Fix {
  /** 0 secrets, 1 blocked/hidden/unreadable, 2 titles/previews/sitemap, 3 speed. */
  tier: 0 | 1 | 2 | 3;
  /** Tier used when the finding is only a warning, if different. */
  warnTier?: 0 | 1 | 2 | 3;
  where: PerStack;
  change: PerStack;
  /** Appended to the change for every stack. */
  always?: string;
}

// ---- Where things usually live, shared by several entries ----

const HEAD: PerStack = {
  "react-vite": "`index.html` at the project root (the `<head>` Vite serves for every route)",
  nextjs: "the `metadata` export in `app/layout.tsx` and per-page `metadata` / `generateMetadata` in `app/**/page.tsx` (Pages Router: `next/head`)",
  "tanstack-start": "the `head()` option of the root route in `src/routes/__root.tsx`, and per-route `head()` in `src/routes/`",
  sveltekit: "`<svelte:head>` in `src/routes/+layout.svelte` or `src/routes/+page.svelte` (site-wide tags can go in `src/app.html`)",
  astro: "the `<head>` of your layout, usually `src/layouts/Layout.astro`",
  "static-html": "the `<head>` of `index.html` (and of each other `.html` page)",
  other: "the HTML `<head>` template of the homepage (an `index.html`, the root layout, or the framework's head/meta config)",
};

const ROBOTS_FILE: PerStack = {
  "react-vite": "`public/robots.txt`",
  nextjs: "`app/robots.ts` (or a static `public/robots.txt`)",
  "tanstack-start": "`public/robots.txt`",
  sveltekit: "`static/robots.txt`",
  astro: "`public/robots.txt`",
  "static-html": "`robots.txt` at the site root, next to `index.html`",
  other: "`robots.txt` in the folder your build copies to the site root as-is (often `public/` or `static/`)",
};

const IMAGES: PerStack = {
  "react-vite": "the hero component in `src/` and the image file in `public/` or `src/assets/`",
  nextjs: "the hero section of `app/page.tsx` (or the component it renders) and the image in `public/`",
  "tanstack-start": "the hero component in `src/routes/index.tsx` (or what it renders) and the image in `public/`",
  sveltekit: "the hero in `src/routes/+page.svelte` and the image in `static/` or `src/lib/assets/`",
  astro: "the hero in `src/pages/index.astro` or its components, and the image in `src/assets/` or `public/`",
  "static-html": "the hero `<img>` in `index.html` and the image file",
  other: "the component or template that renders the main (hero) image, and the image file",
};

const SCRIPTS: PerStack = {
  "react-vite": "`index.html` (third-party `<script>` tags) and the entry `src/main.tsx` / `src/App.tsx` (large imports)",
  nextjs: "`app/layout.tsx` (scripts and providers loaded on every page) and client components (`'use client'`)",
  "tanstack-start": "the root route `src/routes/__root.tsx` (scripts in `head()` / `scripts()`) and large client imports",
  sveltekit: "`src/app.html` and `src/routes/+layout.svelte` (scripts loaded on every page)",
  astro: "`src/layouts/Layout.astro` (scripts) and components with `client:*` directives",
  "static-html": "the `<script>` tags in `index.html`",
  other: "the root layout or HTML template (scripts loaded on every page) and the app's entry file",
};

const ORIGIN = "{origin}"; // replaced with the checked site's origin

// ---- The table ----

const FIXES: Record<string, Fix> = {
  // Launch check ids
  exposed_secrets: {
    tier: 0,
    where: {
      "react-vite": "`.env*` variables with the `VITE_` prefix (Vite puts every `VITE_` variable into the browser code) and the `src/` files that read them through `import.meta.env`",
      nextjs: "`.env*` variables with the `NEXT_PUBLIC_` prefix, and files marked `'use client'` that use the key",
      "tanstack-start": "`.env*` variables with the `VITE_` prefix and component or route code that runs in the browser",
      sveltekit: "variables read through `$env/static/public` or `$env/dynamic/public` (`PUBLIC_` prefix), and `.svelte` / `+page.ts` files that use the key",
      astro: "`.env*` variables with the `PUBLIC_` prefix, and components hydrated with `client:*` that use the key",
      "static-html": "inline `<script>` blocks and the `.js` files shipped with the site",
      other: "environment variables exposed to the browser bundle (prefixes like `VITE_`, `NEXT_PUBLIC_`, `PUBLIC_`) and any client-side file that contains the key; search the repository for the start of the key shown above",
    },
    change: {
      "react-vite": "Move every call that needs the key to server-side code (a serverless or edge function, or your backend) and call that from the browser. Read the key there from a variable without the `VITE_` prefix.",
      nextjs: "Move the call into a Route Handler (`app/api/.../route.ts`) or a Server Action, read the key from a variable without the `NEXT_PUBLIC_` prefix, and call that from the client.",
      "tanstack-start": "Move the call into a server function (`createServerFn`) or a server route, and read the key there from `process.env` with no `VITE_` prefix.",
      sveltekit: "Move the call into `+page.server.ts`, `+server.ts` or a form action and read the key from `$env/static/private` (no `PUBLIC_` prefix).",
      astro: "Move the call into an API endpoint in `src/pages/api/` or the frontmatter of an on-demand rendered page, and read the key from a variable without the `PUBLIC_` prefix.",
      "static-html": "A static site cannot keep a secret: move the call behind a small serverless function at your host and call that instead.",
      other: "Move every call that needs the key to server-side code and read the key from a server-only environment variable.",
    },
    always:
      " Removing it from the code is not enough: the site owner must revoke the key at the provider and create a new one, because it has been public and anyone may have copied it. Put the new key only in server-side environment variables, never in the repository or in the chat.",
  },
  https: {
    tier: 1,
    where: { other: "the hosting or deployment settings for the domain (usually not the code)" },
    change: {
      other:
        "Turn on HTTPS with a valid certificate for this domain at the host, and redirect every http:// request to https:// (a redirect rule in the host config, such as `vercel.json`, `netlify.toml` or the web server config).",
    },
  },
  noindex: {
    tier: 1,
    where: {
      "react-vite": "`<meta name=\"robots\">` in `index.html`, or an `X-Robots-Tag` header in the host config (`vercel.json`, `netlify.toml`, `public/_headers`)",
      nextjs: "`robots` in the `metadata` export (`app/layout.tsx` or the page), or `X-Robots-Tag` set in `next.config.*` `headers()` or `middleware.ts`",
      "tanstack-start": "a `{ name: 'robots' }` meta entry in a route's `head()` (start with `src/routes/__root.tsx`), or a header set by server middleware or the host config",
      sveltekit: "`<meta name=\"robots\">` in `src/app.html` or `<svelte:head>`, or an `X-Robots-Tag` header set in `src/hooks.server.ts` or `setHeaders`",
      astro: "`<meta name=\"robots\">` in `src/layouts/*.astro`, or a header set in `src/middleware.ts` or the host config",
      "static-html": "`<meta name=\"robots\">` in `index.html`, or `X-Robots-Tag` in the host config (`_headers`, `.htaccess`, `netlify.toml`, `vercel.json`)",
      other: "a `<meta name=\"robots\" content=\"noindex\">` tag in the page head, or an `X-Robots-Tag: noindex` header from the app, middleware or host config; search the repository for `noindex`",
    },
    change: {
      nextjs: "Remove `index: false` from `robots` in the metadata (or set `robots: { index: true, follow: true }`) for production, and remove any `X-Robots-Tag: noindex` header. If previews need it, set it only when the deployment is not production.",
      other: "Remove the noindex instruction for the production site. If preview or staging deployments need it, add it only when the deployment is not production (an environment check).",
    },
  },
  robots: {
    tier: 1,
    warnTier: 2,
    where: ROBOTS_FILE,
    change: {
      nextjs: `Return \`{ rules: { userAgent: "*", allow: "/" }, sitemap: "${ORIGIN}/sitemap.xml" }\` from the default export of \`app/robots.ts\`. If it disallows "/" for all user agents, remove that rule.`,
      other: `Serve a plain-text robots.txt that allows crawling and names the sitemap:\n\`User-agent: *\` / \`Allow: /\` / \`Sitemap: ${ORIGIN}/sitemap.xml\` (one per line). If it has \`Disallow: /\` under \`User-agent: *\`, remove that line.`,
    },
  },
  ai_crawlers_allowed: {
    tier: 1,
    where: ROBOTS_FILE,
    change: {
      other:
        "Ask the site owner first: blocking AI crawlers can be a deliberate choice. If they want AI assistants to read the site, remove the `Disallow` rules for the crawlers named above (for example GPTBot, ClaudeBot, PerplexityBot).",
    },
  },
  readable_without_js: {
    tier: 1,
    where: {
      "react-vite": "`index.html` (it ships an empty `<div id=\"root\">`) and the build setup in `vite.config.ts`",
      nextjs: "the page and layout files in `app/`: look for `'use client'` at the top of `page.tsx` or `layout.tsx`, `dynamic(..., { ssr: false })`, and content loaded in `useEffect`",
      "tanstack-start": "routes in `src/routes/`: look for `ssr: false` on a route or the root, and content loaded only in effects",
      sveltekit: "`export const ssr = false` in `src/routes/+layout.ts` or `+page.ts`, and content loaded in `onMount`",
      astro: "components rendered with `client:only` and content fetched in the browser",
      "static-html": "`index.html` and the scripts that build the page content",
      other: "the app's entry HTML and its rendering setup",
    },
    change: {
      "react-vite": "Pre-render the public routes to HTML at build time (for example with a static-site-generation plugin for Vite and React such as `vite-react-ssg`) so their text is in the HTML. A smaller first step: put a plain-HTML version of the homepage heading, main text and links inside `<div id=\"root\">` in `index.html`; React replaces it when it starts.",
      nextjs: "Render the main content on the server: keep `page.tsx` a Server Component, move only interactive parts into small client components, and load data on the server instead of in `useEffect`.",
      "tanstack-start": "Keep SSR on for public routes and load their data in the route `loader` so it is in the server HTML, or prerender the public routes at build time.",
      sveltekit: "Remove `ssr = false` (or add `export const prerender = true` for pages that are the same for everyone) and load data in `load` functions (`+page.ts` / `+page.server.ts`) instead of `onMount`.",
      astro: "Render the content in `.astro` markup; use `client:load` or `client:visible` instead of `client:only` so components are also rendered to HTML.",
      "static-html": "Write the main text into `index.html` itself instead of inserting it with JavaScript.",
      other: "Make the server or the build send the page text in the HTML (server-side rendering or pre-rendering at build time) instead of creating all content in the browser.",
    },
  },
  title: {
    tier: 2,
    where: HEAD,
    change: {
      nextjs: "Set `export const metadata = { title: { default: \"<Product> – <what it does>\", template: \"%s | <Product>\" } }` in `app/layout.tsx`, and a `title` per page.",
      "tanstack-start": "Return `meta: [{ title: \"<Product> – <what it does>\" }]` from the root route's `head()`, and a title per route.",
      sveltekit: "Add `<svelte:head><title><Product> – <what it does></title></svelte:head>` to the homepage (and a title on each page).",
      other: "Set `<title>` to the product name and what it does in a few words (about 50–60 characters), for example `<title>Acme – Invoicing for freelancers</title>`. Replace starter-template titles like \"Vite + React\".",
    },
  },
  description: {
    tier: 2,
    where: HEAD,
    change: {
      nextjs: "Add `description: \"...\"` to the `metadata` export in `app/layout.tsx` (and per page): one or two sentences, about 120–160 characters, saying what the site offers.",
      "tanstack-start": "Add `{ name: \"description\", content: \"...\" }` to `meta` in the root route's `head()`: one or two sentences saying what the site offers.",
      other: "Add `<meta name=\"description\" content=\"...\">` with one or two sentences (about 120–160 characters) saying what the site offers.",
    },
  },
  link_preview: {
    tier: 2,
    where: HEAD,
    change: {
      nextjs: "Add `openGraph: { title: \"...\", description: \"...\", images: [\"/og.png\"] }` and `metadataBase: new URL(\"" + ORIGIN + "\")` to the metadata in `app/layout.tsx` (or add `app/opengraph-image.png`). Use a 1200×630 image.",
      "tanstack-start": "Add `{ property: \"og:title\", content: \"...\" }` and `{ property: \"og:image\", content: \"" + ORIGIN + "/og.png\" }` to `meta` in the root route's `head()`, and put a 1200×630 `og.png` in `public/`.",
      other: "Add `<meta property=\"og:title\" content=\"...\">` and `<meta property=\"og:image\" content=\"" + ORIGIN + "/og.png\">` (an absolute URL to a 1200×630 image) to the head, and add the image to the public files.",
    },
  },
  sitemap: {
    tier: 2,
    where: {
      "react-vite": "`public/sitemap.xml` (or a script that writes it at build time)",
      nextjs: "`app/sitemap.ts`",
      "tanstack-start": "`public/sitemap.xml`, or a server route that returns it",
      sveltekit: "`src/routes/sitemap.xml/+server.ts`",
      astro: "the `@astrojs/sitemap` integration in `astro.config.mjs` (needs `site` set)",
      "static-html": "`sitemap.xml` at the site root, next to `index.html`",
      other: "a `sitemap.xml` served at the site root",
    },
    change: {
      nextjs: "Export a default function from `app/sitemap.ts` that returns `[{ url: \"" + ORIGIN + "/\" }, ...]` for every public page, and name it in robots (`sitemap` field of `app/robots.ts`).",
      sveltekit: "Add a `GET` handler that returns the XML sitemap of every public page with `Content-Type: application/xml`, and add a `Sitemap:` line to `static/robots.txt`.",
      astro: "Install `@astrojs/sitemap`, add it to `integrations` and set `site: \"" + ORIGIN + "\"` in `astro.config.mjs`; it writes `sitemap-index.xml`. Name that in `robots.txt`.",
      other: "Publish an XML sitemap that lists every public page's full URL (`<urlset><url><loc>" + ORIGIN + "/</loc></url>...</urlset>`) as a real file, so the app's catch-all route does not answer `/sitemap.xml` with the app's HTML, and add `Sitemap: " + ORIGIN + "/sitemap.xml` to robots.txt.",
    },
  },
  not_found_status: {
    tier: 2,
    where: {
      "react-vite": "the host's single-page-app fallback rule (`vercel.json` rewrites, `netlify.toml` or `public/_redirects` with `/* /index.html 200`)",
      nextjs: "catch-all and dynamic routes (`[slug]`, `[...slug]`) and `app/not-found.tsx`",
      "tanstack-start": "route loaders and the root route's `notFoundComponent`",
      sveltekit: "`load` functions in `src/routes/**/+page.ts` / `+page.server.ts` and `src/routes/+error.svelte`",
      astro: "dynamic routes (`[...slug].astro`) and `src/pages/404.astro`",
      "static-html": "the host's error-page settings",
      other: "the catch-all route or the host's fallback rule that serves the app for every address",
    },
    change: {
      "react-vite": "Make unknown addresses answer with status 404: limit the fallback rewrite to the app's real routes, or serve a `404.html` with status 404 for everything else. Keep the in-app not-found screen for links inside the app.",
      nextjs: "Call `notFound()` from `next/navigation` when a slug does not exist, and add `app/not-found.tsx`, so Next.js answers 404.",
      "tanstack-start": "Throw `notFound()` in loaders for items that do not exist and set a `notFoundComponent`; with SSR the response status is then 404.",
      sveltekit: "Throw `error(404, \"Not found\")` from `@sveltejs/kit` in the `load` function when the item does not exist.",
      astro: "Add `src/pages/404.astro`, and in dynamic routes set `Astro.response.status = 404` for slugs that do not exist.",
      "static-html": "Add a `404.html` and configure the host to serve it with status 404 for missing addresses (instead of `index.html` with 200).",
      other: "Answer with status 404 for addresses that do not exist instead of serving the app's page with 200.",
    },
  },

  // Lighthouse SEO audit ids from the speed scan that the launch check does not cover
  "http-status-code": {
    tier: 1,
    where: { other: "the server, the host config, or the route that serves the homepage" },
    change: { other: "Make the homepage answer with status 200 (not an error or a redirect loop)." },
  },
  "image-alt": {
    tier: 2,
    where: { other: "the components and templates that render images (search for `<img` and `<Image`)" },
    change: { other: "Give every meaningful image an `alt` text that says what it shows; use `alt=\"\"` for purely decorative images." },
  },
  "link-text": {
    tier: 2,
    where: { other: "the components with links like \"click here\" or \"learn more\"" },
    change: { other: "Replace vague link texts with words that say where the link goes." },
  },
  "crawlable-anchors": {
    tier: 2,
    where: { other: "navigation components that move between pages" },
    change: {
      other: "Use real `<a href=\"/path\">` links (the router's Link component renders them) instead of `onClick` navigation or `href=\"javascript:...\"`.",
    },
  },
  canonical: {
    tier: 2,
    where: HEAD,
    change: { other: "Point `<link rel=\"canonical\">` at the page's own final address (absolute https URL), or remove it if it points somewhere wrong." },
  },

  // Speed: slow first answer (from the measured time to first byte)
  slow_server: {
    tier: 3,
    where: {
      nextjs: "the homepage route (`app/page.tsx`) and the data it loads",
      sveltekit: "the homepage's `+page.ts` / `+page.server.ts` and `+layout.server.ts`",
      astro: "`astro.config.mjs` (`output`) and the homepage's frontmatter",
      "tanstack-start": "the root and homepage route loaders",
      "react-vite": "the host settings (the HTML itself is a static file)",
      "static-html": "the host settings (the HTML itself is a static file)",
      other: "the code that renders the homepage and the data it loads before answering",
    },
    change: {
      nextjs: "Make public pages static or cached: avoid `cookies()`, `headers()` and `cache: \"no-store\"` on them, add `export const revalidate = 3600` (or another interval), and cache slow data calls.",
      sveltekit: "Add `export const prerender = true` for pages that are the same for everyone, or set `Cache-Control` with `setHeaders` in `load`, and cache slow data calls.",
      astro: "Keep public pages prerendered (static output, or `export const prerender = true`) and cache slow data calls.",
      "tanstack-start": "Prerender public routes or send `Cache-Control: s-maxage=...` for them, and keep slow data calls out of the root loader.",
      "react-vite": "A static file should answer fast, so check the host: its region relative to visitors, and caching headers (hashed files in `assets/` can use `Cache-Control: public, max-age=31536000, immutable`).",
      "static-html": "A static file should answer fast, so check the host: its region relative to visitors, and caching headers for the HTML and assets.",
      other: "Cache the HTML of public pages (static generation, or `Cache-Control: s-maxage=...`) and avoid slow database or API calls before the first byte is sent.",
    },
  },

  // Speed blockers (diagnosis.blockers[].kind)
  popup: {
    tier: 3,
    where: { other: "the component that opens the popup or modal on page load" },
    change: { other: "Do not open the popup on load: show it after a user action or a delay, or make it a small banner that is not the largest thing on screen." },
  },
  cookie_banner: {
    tier: 3,
    where: { other: "the cookie or consent banner component or script (often in the root layout or `index.html`)" },
    change: { other: "Make the banner a compact bar at the bottom of the screen with plain text, so the page's own content is the largest element; keep it rendered in the HTML rather than injected late." },
  },
  late_render: {
    tier: 3,
    where: IMAGES,
    change: {
      other: "Render the main heading or hero image directly in the HTML: remove entrance animations that start it hidden (`opacity: 0`), and do not wait for a slider or script to show the first slide.",
    },
  },
  late_discovery: {
    tier: 3,
    where: IMAGES,
    change: {
      nextjs: "Render the hero with `next/image` and the `priority` prop (`preload` in newer Next.js versions), not as a CSS background and not lazy-loaded.",
      astro: "Use `<Image>` from `astro:assets` with `loading=\"eager\"` and `fetchpriority=\"high\"` for the hero, not a CSS background.",
      other: "Use a real `<img>` in the HTML for the hero (not a CSS background or an image added by script), remove `loading=\"lazy\"` from it, and add `fetchpriority=\"high\"` (or `<link rel=\"preload\" as=\"image\">` in the head).",
    },
  },
  large_image: {
    tier: 3,
    where: IMAGES,
    change: {
      nextjs: "Serve the hero through `next/image` with correct `sizes`, and export the source at no more than about twice its displayed width.",
      astro: "Use `<Image>` / `<Picture>` from `astro:assets` with `widths` and `formats={[\"avif\", \"webp\"]}`.",
      sveltekit: "Resize the source file and serve WebP/AVIF, for example with `@sveltejs/enhanced-img` (`<enhanced:img>`).",
      other: "Resize the image to about twice its displayed width, save it as WebP or AVIF, and use `srcset` / `sizes` so phones get a smaller file.",
    },
  },
  heavy_scripts: {
    tier: 3,
    where: SCRIPTS,
    change: {
      nextjs: "Load third-party scripts with `next/script` and `strategy=\"lazyOnload\"`, and load heavy client components with `next/dynamic` only where they are used.",
      "react-vite": "Split large routes and components with `React.lazy` and dynamic `import()`, and load third-party scripts with `defer` or after the page is interactive.",
      other: "Remove scripts the page does not need, load third-party scripts with `defer` or after load, and split large bundles so the homepage loads only its own code.",
    },
  },
  layout_shift: {
    tier: 3,
    where: { other: "images, embeds, banners and web fonts above the fold" },
    change: {
      other: "Give images and embeds `width` and `height` (or `aspect-ratio`), reserve space for banners and content loaded later, and use `font-display: optional` or a size-matched fallback font.",
    },
  },
  render_blocking: {
    tier: 3,
    where: HEAD,
    change: {
      nextjs: "Load fonts with `next/font` instead of a stylesheet from another site, and load third-party scripts with `next/script`.",
      astro: "Self-host fonts (for example via Fontsource) and add `defer` or `async` to third-party scripts.",
      other: "Self-host web fonts instead of loading CSS from another site, add `defer` or `async` to third-party scripts in the head, and preconnect to origins you still need.",
    },
  },
};

/** Lighthouse SEO audits the launch check already covers (skipped when the launch check ran). */
const COVERED_BY_LAUNCH: Record<string, string> = {
  "document-title": "title",
  "meta-description": "description",
  "is-crawlable": "noindex",
  "robots-txt": "robots",
};

// ---- Building the plan ----

interface Step {
  tier: number;
  rank: number; // 0 fail, 1 warn, 2 speed scan finding
  order: number;
  title: string;
  what: string;
  key: string;
  fallbackChange?: string;
}

function pick(m: PerStack, stack: Stack): string {
  return m[stack] ?? m.other;
}

function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : t + ".";
}

function blockerWhat(b: Blocker): string {
  const metric = (b.metric || "").toUpperCase();
  const value = b.metric === "cls" ? (b.value / 1000).toFixed(2) : `${(b.value / 1000).toFixed(1)} s`;
  const sources = b.sources?.length ? ` Cause: ${b.sources.slice(0, 3).join(", ")}.` : "";
  return `Measured on the speed scan: ${metric ? `${metric} ${value}` : "a slow load"}.${sources}`;
}

function collectSteps(speed: PageAnalyzeResponse | undefined, launch: LaunchCheckResponse | undefined): Step[] {
  const steps: Step[] = [];
  let order = 0;

  for (const c of launch?.checks ?? []) {
    if (c.status !== "fail" && c.status !== "warn") continue;
    const fix = FIXES[c.id];
    const tier = c.status === "warn" && fix?.warnTier !== undefined ? fix.warnTier : fix?.tier ?? 2;
    steps.push({
      tier,
      rank: c.status === "fail" ? 0 : 1,
      order: order++,
      title: c.title,
      what: sentence(c.detail || c.title),
      key: c.id,
      fallbackChange: c.fix,
    });
  }

  if (speed && !speed.already_on_fast_site) {
    const devices = [speed.mobile, speed.desktop].filter((d): d is DeviceResult => d != null);

    if (mentionReasons(speed).includes("slow_server")) {
      const lab = Math.max(0, ...devices.map((d) => parseMs(d.time_to_first_byte) ?? 0));
      const field = Math.max(0, ...devices.map((d) => d.field?.ttfb_p75_ms ?? d.origin_field?.ttfb_p75_ms ?? 0));
      const measured = [
        lab > 0 && `${Math.round(lab)} ms in the lab test`,
        field > 0 && `${Math.round(field)} ms for most real visitors (Google field data, 75th percentile)`,
      ].filter(Boolean);
      steps.push({
        tier: 3,
        rank: 2,
        order: order++,
        title: "The server is slow to answer",
        what: `The first answer from the server takes ${measured.join(" and ") || "too long"}, which delays everything else on the page.`,
        key: "slow_server",
      });
    }

    const seenKinds = new Set<string>();
    for (const d of devices) {
      for (const b of d.diagnosis?.blockers ?? []) {
        if (seenKinds.has(b.kind)) continue;
        seenKinds.add(b.kind);
        steps.push({
          tier: 3,
          rank: 2,
          order: order++,
          title: BLOCKERS[b.kind] ?? `Speed issue: ${b.kind.replace(/_/g, " ")}`,
          what: blockerWhat(b),
          key: b.kind,
        });
      }
    }

    const seenAudits = new Set<string>();
    for (const d of devices) {
      for (const f of d.seo_findings ?? []) {
        if (seenAudits.has(f.id)) continue;
        seenAudits.add(f.id);
        if (launch && COVERED_BY_LAUNCH[f.id]) continue;
        const key = COVERED_BY_LAUNCH[f.id] ?? f.id;
        steps.push({
          tier: FIXES[key]?.tier ?? 2,
          rank: 2,
          order: order++,
          title: f.title,
          what: `Google's Lighthouse SEO audit reports: ${sentence(f.title)}`,
          key,
          fallbackChange: `Fix what the Lighthouse audit \`${f.id}\` reports in the page templates.`,
        });
      }
    }
  }

  return steps.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.order - b.order);
}

function renderStep(n: number, s: Step, stack: Stack, origin: string): string[] {
  const fix = FIXES[s.key];
  const where = fix ? pick(fix.where, stack) : "find where this is set in the code (page templates, the root layout, or the host config)";
  let change = fix ? pick(fix.change, stack) + (fix.always ?? "") : s.fallbackChange?.trim() || "Fix the issue described above.";
  change = change.split(ORIGIN).join(origin);
  const indent = (t: string) => t.replace(/\n/g, "\n   ");
  return [
    `${n}. ${s.title.trim().replace(/[.!?]$/, "")}`,
    `   What is wrong: ${indent(s.what)}`,
    `   Where (${stack}): ${indent(where)}`,
    `   Change: ${indent(change)}`,
  ];
}

function originOf(url: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.origin;
  } catch {
    return "https://<your-domain>";
  }
}

function scoreClause(speed: PageAnalyzeResponse | undefined): string {
  if (!speed || speed.already_on_fast_site) return "";
  const parts = [
    speed.mobile && `mobile ${speed.mobile.performance_score}/100`,
    speed.desktop && `desktop ${speed.desktop.performance_score}/100`,
  ].filter(Boolean);
  return parts.length ? ` Speed score: ${parts.join(", ")}.` : "";
}

function reason(err: unknown): string {
  return err instanceof FastsiteError ? err.message.replace(/\.$/, "") : "it could not be run";
}

export interface FixPlanInputs {
  url: string;
  stack: Stack;
  speed?: PageAnalyzeResponse;
  launch?: LaunchCheckResponse;
  speedError?: unknown;
  launchError?: unknown;
}

/** Pure: builds the plan text from the two results (or their errors). */
export function buildFixPlan(i: FixPlanInputs): string {
  const site = i.launch?.final_url || i.launch?.url || i.url;
  const origin = originOf(site);
  const steps = collectSteps(i.speed, i.launch);
  const lines: string[] = [];

  const count = steps.length
    ? `${steps.length} change${steps.length === 1 ? "" : "s"} to make, most important first.`
    : "no changes needed in the checks that ran.";
  lines.push(`Fix plan for ${site} (stack: ${i.stack}): ${count}${scoreClause(i.speed)}`);

  if (i.launchError !== undefined) {
    lines.push(`Missing: the launch check (${reason(i.launchError)}). This plan is built from the speed scan only.`);
  }
  if (i.speedError !== undefined) {
    lines.push(`Missing: the speed scan (${reason(i.speedError)}). This plan is built from the launch check only.`);
  } else if (i.speed?.already_on_fast_site) {
    lines.push("Missing: the speed scan, which does not run for sites already on fast.site. This plan is built from the launch check only.");
  }
  if (steps.length) {
    lines.push("These are suggestions for this codebase: confirm with the site owner before changing code, and change only files in this repository.");
  }

  steps.forEach((s, idx) => {
    lines.push("", ...renderStep(idx + 1, s, i.stack, origin));
  });

  const unknown = (i.launch?.checks ?? []).filter((c: LaunchCheckItem) => c.status === "unknown");
  if (unknown.length) {
    lines.push("", `Could not check: ${unknown.map((c) => `${c.title.replace(/[.!?]$/, "")} (${c.detail.replace(/[.!?]$/, "")})`).join("; ")}.`);
  }

  const mention = fastsiteMention(i.speed);
  if (mention) lines.push("", mention);
  lines.push("", "After changing and redeploying, run launch_check with recheck: true.");
  return lines.join("\n");
}

export async function fixPlan(client: FastsiteClient, url: string, stack: Stack = "other"): Promise<string> {
  const target = url.trim();
  if (!target) throw new FastsiteError("Give a website address to check, like https://example.com.");
  if (!STACKS.includes(stack)) throw new FastsiteError(`stack must be one of: ${STACKS.join(", ")}.`);
  const [speed, launch] = await Promise.allSettled([fetchSpeedScan(client, target), fetchLaunchCheck(client, target)]);
  if (speed.status === "rejected" && launch.status === "rejected") {
    throw new FastsiteError(
      `Neither check could run. Speed scan: ${reason(speed.reason)}. Launch check: ${reason(launch.reason)}.`,
    );
  }
  return buildFixPlan({
    url: target,
    stack,
    speed: speed.status === "fulfilled" ? speed.value : undefined,
    launch: launch.status === "fulfilled" ? launch.value : undefined,
    speedError: speed.status === "rejected" ? speed.reason : undefined,
    launchError: launch.status === "rejected" ? launch.reason : undefined,
  });
}
