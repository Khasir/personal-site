# personal-site

Source code (+ related stuff) for Khasir's personal website. The following README is handwritten, based on an earlier AI-generated version.

---

## Overview

- [Jekyll](https://jekyllrb.com/) static site
- Deployed on [Cloudflare Pages](https://developers.cloudflare.com/pages/)
- Comments use:
  - [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/)
  - [D1 SQLite database](https://developers.cloudflare.com/d1/)
- Comment notifier uses:
  - [Cloudflare Worker](https://developers.cloudflare.com/workers/) set to run hourly
  - [Resend](https://resend.com/) free tier


## Features

- Homepage with feed of most recent posts
- Comments can be added on most body text
- Notify owner of new comments hourly
- Click to pop up images
- Preview when hovering over links and footnotes
- Auto-generated pages for tags
- Password-protected posts (but no images or footnotes in these posts)
- Toggleable accessibility mode
- Site works on mobile
- Comment navigator
- Audio files for posts
- Previous and next-page arrows
- Guestbook
- RSS feed

## Local development

How to run locally:

```sh
# First time only
git submodule update --init     # pulls in ./content
bundle install
npm install
cp .dev.vars.example .dev.vars  # fill in values as needed
npm run d1:migrate:local        # also need to run whenever a new migration is made

# Build site
npm run build

# Serve site and comment functions
npm run site:local

# Run comment notifier service
npm run notifier:local
# Can then visit to trigger manually: http://localhost:<port>/__scheduled
```

## Local testing

Ensure Chromium is installed for Playwright:

```sh
npx playwright install chromium
```

Test locally:

```sh
npm test
```

## Creating a password-protected post

1. Write the post.
2. Set the link preview to "This post is password-protected."
3. Run `ENCRYPTED_POST_PASSWORD="your phrase here" npm run encrypt-post -- <source.md> <dest.md>`.
  - If that doesn't work, pass in `password="your phrase here"`.
4. Delete the original post or just ensure it doesn't get committed.
5. (Optional) Decrypt the post with `ENCRYPTED_POST_PASSWORD="your phrase here" npm run decrypt-post -- <source.md> <dest.md>`

## Deployment

Automatically deployed on merge and push to `main`:
- Website changes
- Comment functionality

Not automatically deployed:
- Comment database migrations
- Comment notifier

The last two need to be deployed via the following:

```sh
# For dev:
npm run d1:migrate:dev
npm run notifier:deploy:dev

# For main:
npm run d1:migrate:prod
npm run notifier:deploy:prod
```

### Initial deployment

#### Prod

1. Created a D1 DB via `npx wrangler d1 create personal-site-comments`, then paste the returned values into `wrangler.toml`.
2. Ran `npm run d1:migrate:prod` to apply the schema to the prod database.
3. In the Cloudflare web UI, created an app that connects the repo in the Cloudflare dashboard as a Pages project ([add'l info here](https://developers.cloudflare.com/pages/get-started/git-integration/)):
    - Compute -> Workers and Pages -> Create application -> Get started with Pages -> Continue with GitHub
    - Selected framework preset: Jekyll
    - Set build command: `node scripts/check-env.js && jekyll build`
    - Set build output directory: `_site`
    - Added environment vars:
        - Secret: `IP_HASH_SALT` = whatever
    - Note that Ruby version is read from [.ruby-version](./.ruby-version)
4. Enabled automatic deployments only for `main`.

#### Dev

1. Created dev DB via `npx wrangler d1 create personal-site-comments-dev`, then pasted values into `wrangler.toml` under `[[env.preview.d1_databases]]`.
2. Ran `npm run d1:migrate:dev` to apply the schema to the dev DB.
