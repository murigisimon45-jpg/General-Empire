# General Empire

Kenyan wealth-building simulator (single-file game) with Supabase Auth + progress saving.

## Files
- `index.html` – the whole game. Supabase URL + anon key are set near the top.
- `supabase-setup.sql` – run once in Supabase SQL Editor.
- `render.yaml` – Render static-site config.

## Deploy
1. Push this folder to a GitHub repo.
2. Render dashboard -> New -> Blueprint -> pick the repo (or New -> Static Site, publish dir `.`).
3. Add the Render URL to Supabase -> Authentication -> URL Configuration (Site URL + Redirect URLs).

Only the public anon key belongs in `index.html`. Never commit the service_role key.
