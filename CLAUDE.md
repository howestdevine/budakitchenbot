# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Cloudflare Worker that scrapes today's lunch menu from https://budakitchen.be/ and serves it as JSON, as a Slack slash-command response, and as an RSS feed. Menu items are in Dutch. Workers AI translates them to English and generates a food photo, which is uploaded to Cloudinary.

## Commands

- `npx wrangler dev`: run locally. Secrets come from `.dev.vars` (gitignored): `CLOUDFLARE_ACCOUNT_ID`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. The `AI` binding calls the real Workers AI even in dev.
- `npx wrangler deploy`: deploy (`wrangler` is not a devDependency, so use `npx`).
- `npx wrangler secret put <NAME>`: set the Cloudinary/account secrets in production.
- `npm run format`: Prettier (single quotes, no semicolons, trailing commas, 80 cols).
- There is no test suite or linter. `npm test` is the template placeholder and exits 1.

## Architecture

- `index.js`: `itty-router` routes plus the Worker's `fetch` and `scheduled` exports.
  - `GET /`: raw stored data as JSON.
  - `POST /slack`: Slack `in_channel` response with the Dutch menu.
  - `GET /rss`: RSS feed. Each item uses the Dutch title, the English description (`enmenu[i]`) and the generated `image` (falls back to a static Buda image).
- Daily caching in KV (binding `budakitchen`), keyed by `YYYYMMDD` (`getDateKey()`) with a 20h TTL. The stored value has the shape `{ menu: string[], enmenu?: string[], image?: string, imageAttempts?: number, imageAttemptAt?: number }`.
- `getData(env)`: on a KV miss, fetches the site and extracts `#short-menu-sec .short-menu p` text with `HTMLRewriter` (`ElementHandler`). It then always calls `getOrCreateImage(env)`. If you change the site selector, check against the live HTML.
- `getOrCreateImage(env)`: if the stored entry has no `image`, it translates every item (`services/translation.js`, `@cf/google/gemma-4-26b-a4b-it` with a menu-translator system prompt and thinking disabled; it falls back to the Dutch text on error), picks one at random, and generates an image (`services/image.js`). It runs on every request, so it is rate-limited through KV: at most `MAX_IMAGE_ATTEMPTS` (3) per day, at least 30 minutes apart, and each attempt is recorded before the AI calls start so concurrent requests skip. Without that limit a failing image is retried on every RSS poll and burns the free 10,000-neuron daily quota. `enmenu` is saved as soon as at least one item really got translated, so retries don't pay for translation again. This runs in the request path, so the request that triggers an attempt can be slow.
- `services/image.js`: FLUX.2 [klein] 9B via `env.AI.run('@cf/black-forest-labs/flux-2-klein-9b', { multipart })` (form data in, base64 `image` out, generated at 1152x864, under 1 MP to stay in the free tier). A text overlay sits about 1/4 from the bottom of the final image, so the plate must sit high. FLUX ignores camera-angle wording, mask-like prompts and layout reference images, and always shoots at table height with the plate centre at about 70% of the height. So the code generates a 4:3 image and has Cloudinary crop the bottom 1152x480 (2.4:1) on upload (incoming `transformation: c_crop,w_1152,h_480,g_south`). That moves the plate centre to about 47%. The scene is a bright, industrial food hall like the real Buda Kitchen, without its terracotta walls or red pipes (too recognisable). The upload is a signed Cloudinary upload (manual SHA-1 signature over sorted params) with `overwrite: true` and `public_id` `menuvandedag`, so the URL is the same every day. Set `CLOUDINARY_PUBLIC_ID=menuvandedag-test` in `.dev.vars` so local tests don't overwrite the image production serves.
- Cron `3 6 * * *` (06:03 UTC) runs `getData` to warm the cache before lunch.
- On a scrape failure or an empty scrape (no menu found on the page), `getData` returns `{ menu: [...] }` with placeholder joke strings, so every route can rely on `data.menu` being an array.
