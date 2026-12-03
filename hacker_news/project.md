# Tech Headlines — Hacker News Top 10

**Date:** December 3, 2026  
**Stack:** HTML5, CSS3, Vanilla JavaScript (ES6+), Supabase Edge Functions (Deno / TypeScript), PostgreSQL, Hacker News Firebase REST API (`v0`)

---

## Overview & Purpose

**Tech Headlines** is a full-stack web application that fetches, processes, persists, and displays real-time technology news from the public Hacker News API using a serverless **Supabase Edge Function** and **PostgreSQL** database.

Previously, the frontend browser executed 26 individual HTTP requests directly against the Hacker News API on every page load. The architecture now offloads all external API aggregation, HTML sanitization, and comment snippet truncation to a Deno-based Edge Function (`get-hn-stories`), which logs a timestamped JSONB snapshot into a `public.hn_snapshots` Postgres table and serves a single consolidated payload to the browser. Visually, the frontend renders this data into an editorial newspaper layout featuring:

* **Front-Page Lead Hierarchy (#1–#5):** Displays the top 5 stories in an asymmetric 12-column editorial grid, complete with proportionally scaled SVG points meters, domain badges, relative timestamps, and HTML-stripped, single-line comment previews.
* **Wire Feed (#6–#10):** Displays the next 5 stories in a clean, two-column compact card layout with clamped headlines and metadata.
* **Strict Overflow Containment:** Enforces flexbox/grid `min-width: 0` rules, text truncation (`text-overflow: ellipsis`), and multi-line clamping (`line-clamp`) to prevent long URLs, code blocks, or headlines from breaking container boundaries.

---

## Architecture & Key Files

* **`index.html`:** Defines the semantic document structure (`<header>` masthead and `<div id="app">` mount point) and contains the client-side JavaScript that queries the Supabase Edge Function endpoint with a single `fetch` call, generates dynamic SVG points rings, and renders the DOM.
* **`style.css`:** Implements the editorial newsprint aesthetic (`Newsreader` serif headlines paired with `Inter` UI metadata), responsive 12-column and 2-column CSS Grid layouts, hover states, and overflow protections.
* **Supabase Edge Function (`get-hn-stories` / `index.ts`):** A Deno TypeScript serverless function that concurrently fetches the top 10 Hacker News story IDs, story metadata, and top 3 comments for the top 5 stories, strips HTML tags into 10-word snippets server-side, stores a snapshot in Postgres, and returns a CORS-enabled JSON response.
* **Supabase PostgreSQL (`public.hn_snapshots`):** Stores historical JSONB snapshots (`id`, `fetched_at`, `stories`) of fetched front-page rankings with Row Level Security (RLS) enabled.

---

## Dated Changelog

### December 3, 2026

* **v1.0 — Initial Two-Step API Prototype (`index.html`)**
  * Implemented asynchronous fetching against `https://hacker-news.firebaseio.com/v0/topstories.json` and `https://hacker-news.firebaseio.com/v0/item/<id>.json` using `fetch`, `async/await`, and `Promise.all`.
  * Rendered the top 5 stories inside a basic ordered list (`<ol>`) displaying story titles, scores, and comment counts (`descendants`), with fallback URLs to Hacker News discussion threads for text-only posts.

* **v1.1 — Card Layout, Indented Comments & Scaled Points Rings (`index.html`)**
  * Replaced the `<ol>` list with individual `<div>` story cards (`.story-card`).
  * Added `createPointsRing()` to dynamically generate SVG progress rings scaled proportionally against the highest-scoring story on the page, displaying the numeric score in the center.
  * Added nested concurrent fetching for up to 3 top-level comments (`story.kids.slice(0, 3)`) per story, filtering out `deleted` and `dead` items.

* **v1.2 — Overflow Containment & UI Polish (`index.html`)**
  * Added `getSnippet()` to strip raw HTML tags (`<p>`, `<code>`, etc.) from comment text and truncate extracts to the first 10 words, eliminating horizontal box overflow.
  * Added `getDomain()` hostname pill badges, `timeAgo()` relative Unix timestamp formatting, rank indicators (`#1`–`#5`), and card hover elevations.

* **v1.3 — Expansion to Top 10 & Two-Tier Grid Split (`index.html`)**
  * Increased story slice from 5 to 10 (`storyIds.slice(0, 10)`).
  * Split rendering into two distinct sections: a compact responsive grid (`.top-grid`) at the top and a detailed card list (`.detailed-list`) below, enforcing `min-width: 0` and `-webkit-line-clamp: 3` across all grid/flex children.

* **v1.4 — External Editorial Newspaper Stylesheet (`style.css`, `index.html`)**
  * Extracted all CSS rules into a dedicated `style.css` file and linked it via `<link rel="stylesheet" href="style.css">`.
  * Redesigned the interface as an editorial news display using `Newsreader` and `Inter` typography, a double-ruled newspaper masthead, warm newsprint background tones (`#faf9f6`), an asymmetric 12-column front-page grid, and a 2-column wire feed.
  * Added the standard unprefixed `line-clamp: 3` property alongside `-webkit-line-clamp: 3` to satisfy CSS linter compatibility checks.

* **v1.5 — Inverted Feature Hierarchy (`index.html`, `style.css`)**
  * Flipped the display priority so that ranks **#1–#5** (Front Page) receive the scaled SVG points rings and comment extract pull-quotes, while ranks **#6–#10** (Wire Feed) render as streamlined compact cards.
  * Adjusted the responsive single-column stacking breakpoint to `920px` to prevent horizontal cramping on the 3-column front-page row (`#3`–`#5`).

* **v2.0 — Supabase Edge Function & Postgres Snapshot Integration (`index.ts`, `index.html`, SQL)**
  * Created the `public.hn_snapshots` PostgreSQL table (`id`, `fetched_at`, `stories` JSONB) with Row Level Security (RLS) and a public read policy.
  * Built and deployed the `get-hn-stories` Deno TypeScript Edge Function via the Supabase Dashboard, moving all 26 Hacker News API requests, HTML tag stripping, and 10-word comment truncation (`getSnippet`) onto the server.
  * Configured the Edge Function with CORS headers and disabled **Enforce JWT Verification** so the static frontend can invoke the endpoint publicly without user authentication tokens.
  * Refactored `index.html` to replace multi-step browser fetching with a single `fetchJson(EDGE_FUNCTION_URL)` call consuming the pre-formatted `top5`, `next5`, and `comment.snippet` payload.