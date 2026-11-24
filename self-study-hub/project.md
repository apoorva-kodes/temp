# AP Study Resource Hub

Build 2 plan: CONFIRMED by Build 2 Planner on October 4, 2026.

## What the app does and who it's for

An AP study resource sharing platform where high school students self-studying AP classes (like AP Physics C, Calculus BC, Chemistry, etc.) can upload, organize, search, and share College Board progress checks, FRQs, practice problems, and class notes. Built for the student creator, Mr. Tortilla, Mr. Deal, and Mr. Sargus. Includes role-based access for Admins and Moderators to review reports, manage users, and message staff or community members directly.

## Sign-in

* Email + password sign-in with password enforcement (8+ characters, lowercase, uppercase, number).
* Sign in with GitHub via OAuth (with dynamic callback redirect to origin/pathname).
* Persistent sessions across refreshes and sign-out functionality.
* Privacy Policy agreement prompt on account creation / first sign-in with **Agree** and **Disagree** buttons stored in `profiles.agreed_policy`.
* Unique username setup on first sign-in for all authentication methods (both Email and GitHub OAuth) to display `@username` handles instead of emails across the app. Automatic fallback handle generation for GitHub users if initial profile creation is bypassed.

## Tables

* `profiles`
  * `id` (uuid, primary key, references auth.users)
  * `username` (text, unique)
  * `agreed_policy` (boolean, default false)
  * `created_at` (timestamp)
* `resources`
  * `id` (uuid, primary key)
  * `user_id` (uuid, references profiles.id)
  * `username` (text)
  * `title` (text)
  * `subject` (text, e.g., AP Physics C: Mechanics)
  * `tags` (text / array)
  * `file_url` (text - signed or direct public link to stored file in `user-files` bucket)
  * `file_name` (text)
  * `file_size` (numeric)
  * `file_path` (text)
  * `created_at` (timestamp)
* `admins`
  * `user_id` (uuid, primary key, references profiles.id)
* `moderators`
  * `user_id` (uuid, primary key, references profiles.id)
* `reports`
  * `id` (uuid, primary key)
  * `target_user_id` (uuid, references profiles.id)
  * `reason` (text)
  * `status` (text, e.g., 'unresolved', 'resolved')
  * `created_at` (timestamp)
* `messages`
  * `id` (uuid, primary key)
  * `sender_id` (uuid, references profiles.id)
  * `receiver_id` (uuid, references profiles.id)
  * `content` (text)
  * `created_at` (timestamp)
  * Indexes: `messages_sender_idx` on `sender_id`, `messages_receiver_idx` on `receiver_id`. Also `admins(user_id)` and `moderators(user_id)` indexes to speed up staff lookups.
  * Must stay in the `supabase_realtime` publication (see "Realtime requirements" below).

## Who can see what

* `profiles`: All signed-in users can read profiles to view usernames. Users can only edit/insert their own profile record.
* `resources`: All signed-in users can read all resource posts (public by default). Users can only insert, update, or delete resource posts where `user_id` matches their own authenticated ID, except Admins and Moderators who can delete reported/violating resources.
* `admins` & `moderators`: Only staff members with appropriate role records can access the Admin Panel and Moderator Dashboard views.
* `messages`:
  * Any authenticated user can send a message where `sender_id` matches their own ID (INSERT policy "Users send messages": `auth.uid() = sender_id`).
  * SELECT policy `messages_select`: a message is readable by its sender, its receiver, or any Admin/Moderator. Staff can read all conversations on purpose.
  * The staff check uses the `public.is_staff()` function (`STABLE`, `SECURITY DEFINER`, `search_path = public`). It reads `admins` and `moderators` directly, skipping their own RLS, so Realtime does not run a chain of nested policy checks for every subscriber on every message. Execute is revoked from `public` and `anon` and granted to `authenticated`. `auth.uid()` and `is_staff()` are wrapped in `(select ...)` inside the policy.
  * In the app, the Messages screen is only reachable by Admins and Moderators (`switchScreen()` restricts `reports` and `messages` to staff). Regular users still receive toast and browser notifications for incoming messages.

## Realtime requirements

* `public.messages` must be in the `supabase_realtime` publication. If it is missing, the channel still reports `SUBSCRIBED` but no events ever arrive.
* Check with:
  ```sql
  select * from pg_publication_tables
  where pubname = 'supabase_realtime' and tablename = 'messages';
  ```
* Re-add with:
  ```sql
  alter publication supabase_realtime add table public.messages;
  ```
* Chat delivery is handled entirely by Supabase Realtime (`postgres_changes`) straight from the browser. No Vercel function or server-side streaming is used, so the app works on GitHub Pages, Vercel, or localhost.

## Buckets

* Bucket Name: `user-files`
* File Size Limit: 25 MB per file
* Allowed File Types: `.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.mp4`, `.webm`, `.ogg`, `.mov`, `.mp3`, `.wav`, `.m4a`, `.pdf`
* Bucket Rules: Publicly readable by all signed-in users; uploads and deletions restricted to the owner of the resource or staff. Upload progress tracked in real-time using native `XMLHttpRequest` progress listeners against the Supabase Storage API.

## Screens

1. Sign In / Sign Up Screen (with working GitHub OAuth sign-in)
2. Privacy Policy Modal (shown on account creation / first sign-in with Agree and Disagree buttons)
3. Username Setup Screen (for first-time sign-ins)
4. Homepage Main Feed (shows user's Saved Files and My Files; top header search triggers redirect to Search Page)
5. Dedicated Search & Filter Hub Screen (contains custom search text input, AP subject filter pills, and in-page live search results display)
6. Dedicated Community Resources Screen (accessed via top navigation bar; displays top 10 most recent files per AP subject)
7. Add Resource View (modal interface for file selection up to 25 MB with real-time percentage progress bar)
8. Main Admin Panel Screen (manage registered user profiles, view upload counts, flag status, ban/delete users, and assign moderators)
9. Moderator Dashboard Screen (review unresolved moderation reports, access messaging directly from header controls, and resolve tickets)
10. Messages View (direct messaging interface between staff and users with live Supabase Realtime message updates, instant display of the sender's own message, thread auto-scrolling, and toast/browser notifications)

## Code files

* `index.html`: Contains all page structural content and CSS styles, loading `config.js` before `app.js`.
* `app.js`: Contains all JavaScript logic, including Supabase client initialization, Realtime channel subscriptions (`postgres_changes`), live chat rendering (`renderMessageHistory()`, `messageBubbleHTML()`, `appendLiveMessage()`), GitHub OAuth authentication, native XHR upload progress tracking, staff permissions/routing, and direct messaging logic.
* `config.js`: Contains only the Supabase project URL and the publishable key (`SUPABASE_ANON_KEY`).

## Rules for every chat

* This app uses exactly three code files: index.html, app.js, config.js. Do not create more.
* index.html contains the HTML and CSS, and loads config.js before app.js.
* config.js contains only the Supabase URL and the publishable key.
* When you change code, name the file and give me the whole file, not a snippet.
* Change nothing I did not ask you to change.
* Never put a secret key in any file.

## Addresses

GitHub Pages URL: to fill in

## Secrets

* GitHub client secret: stored securely in Supabase dashboard under GitHub sign-in settings (never exposed in client code).

## Where we are right now

Architecture restructured: dedicated search page, community resources view, working GitHub OAuth sign-in, real-time native upload progress bar tracking, 25 MB upload limit operational, Admin/Mod panels, Privacy Policy consent modal on first sign-in/sign-up fully configured, and live direct messaging running on Supabase Realtime only (no Vercel streaming). Message delivery to the receiver takes about 2 seconds, down from about 20 seconds before the RLS fix. The sender sees their own message instantly.

## NOT doing, on purpose

* Full-text search inside PDF/DOCX file contents (Requires server backend / OCR — Build 3/4).
* External API integrations or AI file summarization (Build 3 / Build 4).
* Email confirmation / Forgot Password emails (Supabase free tier email limit).
* Vercel serverless HTML streaming for chat (`/api/chat-stream`). Removed because it only worked on Vercel and passed the access token in the URL. Supabase Realtime replaces it.

## Next thing I want to add

Set up additional subject collections or enhance mobile drawer navigation.

## Known notes and possible improvements

* `/favicon.ico` 404 in the console is harmless. Add `<link rel="icon" href="data:,">` to `index.html` to silence it.
* The Tailwind CDN warning in the console is cosmetic.
* Temporary 522 errors on storage requests came from a Supabase incident and were unrelated to the chat.
* If sign-in with GitHub is used on a new domain (for example GitHub Pages), add that URL under Supabase → Authentication → URL Configuration.
* The `/api/chat-stream` file can be deleted from the repo. Nothing calls it.
* Debug lines (`Realtime status` and `Realtime INSERT received` logs, `console.time('insert')`) can be removed once everything is stable.
* Optional speedups not yet applied: a `receiver_id` filter on the Realtime subscription, a guard that stops the channel from being rebuilt on every auth event, a 10-second polling fallback, a single `createSignedUrls` batch call in `loadResources()`, and Supabase Broadcast for near-instant delivery.

## Change log

* October 4, 2026: Planning session with Build 2 Planner. Plan confirmed.
* October 25, 2026: Updated project specification to detail mandatory username onboarding for GitHub.
* November 3, 2026:
  - Removed top navigation search/upload buttons and deleted the homepage "All Community Resources" section.
  - Created a dedicated Search & Filter page with in-page results rendering (no redirect back to feed).
  - Added a "Browse Community Resources" top button and dedicated screen displaying the 10 most recent files per AP subject.
  - Fixed GitHub OAuth sign-in pipeline with dynamic redirect URLs and non-blocking profile resolution.
  - Reinstated real-time file upload progress bar using native `XMLHttpRequest` tracking.
  - Expanded file upload size limit from 10 MB to 25 MB across validation rules and UI labels.
* November 10, 2026:
  - Added real-time messaging using Supabase Realtime (`subscribeToIncomingMessages()`).
  - Added automatic chat thread re-rendering and auto-scrolling (`renderMessageHistory()`).
  - Added toast banners and browser native push notification prompts for incoming direct messages.
  - Updated Moderator Dashboard screen layout to include direct access buttons to the Messages view.
  - Updated permission checks in `switchScreen()` so moderators and admins can navigate seamlessly between reports and direct messaging.
* November 16, 2026:
  - Added the Privacy Policy modal (`#privacy-policy-modal`) to `index.html` with scrollable policy terms and **Agree** / **Disagree** action buttons.
  - Added `promptPrivacyPolicy()` and `savePolicyDecision()` in `app.js` to display the policy on account creation or first sign-in (Email/Password, GitHub OAuth, and Demo Mode), saving `agreed_policy` (`true`/`false`) to Supabase `profiles` and signing out users who disagree.
  - Documented `agreed_policy` in `project.md`.
* November 19, 2026:
  - Moved live chat fully onto Supabase Realtime so it works on GitHub Pages, Vercel, and localhost. Removed `chatStreamController` from `state`, deleted `stopChatHtmlStream()` and all its calls, and deleted the old stream-based `renderMessageHistory()` and `renderMessageHistoryFallback()` (which fetched `/api/chat-stream` with the access token in the URL).
  - Added `messageBubbleHTML()`, a new `renderMessageHistory()` (plain Supabase query, ignores results if the user switched chats mid-load), and `appendLiveMessage()` (appends only messages belonging to the open thread, skips duplicates via `data-msg-id`).
  - Updated the Realtime INSERT handler in `subscribeToIncomingMessages()` to call `appendLiveMessage()`, and the `.subscribe()` callback to reload history on `SUBSCRIBED` so messages missed during a disconnect are caught up.
  - Updated `sendChatMessage()` to use `.select().single()` and call `appendLiveMessage(data)` so the sender sees their message instantly.
  - Fixed 20-second message delay in Supabase: the old `messages` SELECT policy ran `EXISTS` subqueries against `admins` and `moderators`, and the `moderators` policy queried `admins` again, chaining policy checks for every subscriber on every message. Added `public.is_staff()` (`SECURITY DEFINER`), replaced the `messages` SELECT policy with `messages_select` (sender, receiver, or staff), and added indexes on `messages(sender_id)`, `messages(receiver_id)`, `admins(user_id)`, and `moderators(user_id)`. The INSERT policy was left unchanged. Delivery dropped to about 2 seconds.
  - Fixed live updates silently stopping: `public.messages` had dropped out of the `supabase_realtime` publication (channel showed `SUBSCRIBED` but no events arrived). Re-added it with `alter publication supabase_realtime add table public.messages;`. Added a "Realtime requirements" section to `project.md`.