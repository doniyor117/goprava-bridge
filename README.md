# goprava-bridge

The GoPrava bridge on its own: Telegram login (Mini App and bot deep link), Google sign-in
token check, the Telegram bot and optional reminders. It signs short-lived Supabase tokens for
learners.

Copied on 2026-12-19 from `doniyor117/GoPrava-dev` at commit `78151b1` (`apps/bridge` and
`packages/config`). GoPrava-dev keeps its own copy; changes made there do not reach this repo
by themselves.

## Run

Node 24.

```sh
npm ci
npm run build
npm start          # listens on $PORT (default 8787)
npm test
```

`GET /health` answers `{"ok":true}`.

## Deploy on Render (free plan)

- Build: `npm ci --include=dev && npm run build`
- Start: `npm start`
- Health check path: `/health`
- Env `NODE_VERSION=24`

## Environment

Names only; set the values in the host's dashboard, never in Git. Full list and aliases in
`apps/bridge/.env.example`.

| Variable | Alias | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | | project URL |
| `SUPABASE_SECRET_KEY` | `SUPABASE_SERVICE_ROLE_KEY` | secret |
| `SUPABASE_JWT_SECRET` or `SUPABASE_JWT_SIGNING_JWK` | | secret, learner token signer |
| `TELEGRAM_BOT_TOKEN` | `BOT_TOKEN` | secret |
| `LEARNER_APP_URL` | `MINI_APP_URL` | learner origin, no path |
| `GOOGLE_CLIENT_ID` | | public |
| `TELEGRAM_BOT_DELIVERY_MODE` | | `polling` (default) or `webhook` with `TELEGRAM_WEBHOOK_SECRET` |

Run one bridge per bot token, or the bot answers twice.

## Keeping it awake

`.github/workflows/keep-awake.yml` opens `/health` every 10 minutes so Render's free plan
doesn't put the bridge (and its polling bot) to sleep. One service running all month fits in
Render's 750 free instance hours. GitHub pauses scheduled workflows after 60 days with no
repo activity; re-enable it under Actions if that happens.
