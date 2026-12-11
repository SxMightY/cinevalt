# CineVault: movie streaming and download platform

A complete streaming site with a members area and a separate admin dashboard. Admins upload films and series from their computer, and published titles appear on the homepage straight away. Members can stream them in the quality their connection allows, download the titles you allow, and pick up where they left off.

**No dependencies.** It runs on Node.js 22.13 or newer using Node's built-in SQLite database, so there is no `npm install` step and nothing to keep patched besides Node itself. ffmpeg is optional but recommended. With it, the site converts uploads and creates 1080p, 720p and 480p versions automatically.

"CineVault" is a placeholder name. Change it in **Admin › Settings › Site name**.

---

## Quick start (on your computer)

You need [Node.js 22.13+](https://nodejs.org) (check with `node -v`). ffmpeg is optional (`ffmpeg -version`).

```bash
cd cinevault
npm start
```

1. Open **http://localhost:3000**.
2. The terminal prints a one-time link like `http://localhost:3000/admin/setup?token=…`. Open it to create your super admin account. Alternatively, run `npm run create-admin`.
3. Optional: run `npm run seed:demo` to load 15 demo titles (original artwork, a sample clip in three qualities, subtitles, sample members and reviews). You can remove all of it later from **Admin › Settings**.

## Adding your first film

1. Go to **/admin**, choose **Titles › Add title**, fill in the details, and click **Create draft**.
2. On the title's page, upload a **poster** (2:3, e.g. 1000×1500) and a **backdrop** (16:9, e.g. 1920×1080).
3. Drop the **video file** onto the upload box. Large files upload in 8 MB pieces and resume after a dropped connection. With ffmpeg installed:
   - smaller quality versions are created in the background;
   - files that won't play in every browser (MKV, HEVC, ProRes…) are converted to MP4.
4. Optionally add **subtitles** (.vtt or .srt), a **trailer** file or a YouTube/Vimeo link, and pin the title to homepage sections (Featured, Trending, Popular…).
5. Switch on **Allow members to download** if you have the rights to offer downloads, then click **Publish**.

For a **series**, choose *Series* as the type and add episodes. Each episode has its own video and subtitles.

Only upload films you own or have permission to distribute.

---

## What's included

**Public site**
- Homepage with a rotating banner of featured titles, plus rows for Continue watching, Trending, Recently added, Recommended for you, Popular, Top rated and Latest releases, and genre shortcuts.
- Movies, Series and Genres pages with filters, and search covering titles, cast, directors and genres (with live suggestions).
- Title pages with trailer, cast and crew, episodes, star ratings and reviews, and "More like this".
- Video player:
  - quality menu plus automatic quality, which steps down when the connection struggles and up when it recovers;
  - subtitles, playback speed, fullscreen, ±10 s seeking, keyboard shortcuts and double-tap seeking on phones;
  - resumes where the member stopped and plays the next episode automatically.
- Downloads: choose a quality (with file sizes), see live progress, and keep a download history. Interrupted downloads can resume. Admins switch downloads on per title, and per file.
- Accounts:
  - registration, log in and out, forgot password by email, profile and profile photo, change email and password, delete account;
  - My List, favourites, watch history and new-release notifications (in the site's bell menu, plus optional email);
  - About, Contact (messages saved to the database), Privacy policy, Terms and conditions, and a custom 404 page.

**Admin dashboard (`/admin`)**
- Separate admin accounts with roles: **Super admin**, **Admin** and **Editor** (see below).
- Titles: create, edit, publish or unpublish, and delete. Uploads cover video files per quality, posters, backdrops, trailers and subtitles. Also cast and crew, genres, homepage sections, and a download switch.
- Categories and genres: create and edit homepage sections, set their order, choose each section's automatic rule, and pin titles.
- Members: search, filter, block, deactivate, delete, and make someone a moderator (moderators can remove reviews).
- Reviews moderation, the contact inbox, site settings (name, access rules, editable legal pages) and an email test.
- Analytics:
  - totals for titles, members, views, downloads and storage;
  - daily views and downloads for the last 30 days;
  - most-watched titles, new members and recent admin activity.

| Role | Can do |
|---|---|
| Super admin | Everything, including admin accounts |
| Admin | Titles, members, reviews, messages, settings |
| Editor | Titles, categories, genres, reviews |

---

## Configuration

Copy `.env.example` to `.env` and edit it. The important settings:

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | Your real address, e.g. `https://watch.example.com`. Used in emails. `https://` turns on secure cookies. |
| `TRUST_PROXY` | Set to `true` behind Nginx, Caddy, Cloudflare or a host's load balancer. |
| `DATA_DIR` | Where the database and uploads live (default `./data`). **Back this up.** |
| `SMTP_*` | Your email provider's SMTP details. Without them, emails are printed in the server log. |
| `MAIL_API`, `MAIL_API_KEY`, `MAIL_FROM` | Send email through Resend or Brevo's web API instead of SMTP. Use this where SMTP is blocked (for example Railway Free/Hobby). |
| `MAX_VIDEO_MB` | Upload limit per video file (default 20 GB). |

---

## Putting it online

The site keeps its database and videos on disk, so host it somewhere with a **persistent disk**. Plan the disk size around your library: a 2-hour film is roughly 1–2 GB at 1080p, and a bit less again for its 720p and 480p versions.

### Option A: a Linux server (VPS), recommended

This works on any Ubuntu 22.04/24.04 server (DigitalOcean, Hetzner, Contabo, AWS Lightsail…).

```bash
# 1. Install Node.js 22 and ffmpeg
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs ffmpeg

# 2. Copy the project to /opt/cinevault, then:
cd /opt/cinevault
cp .env.example .env       # set PUBLIC_URL, TRUST_PROXY=true, SMTP_*
sudo useradd --system --home /opt/cinevault cinevault && sudo chown -R cinevault /opt/cinevault
```

Create `/etc/systemd/system/cinevault.service`:

```ini
[Unit]
Description=CineVault
After=network.target

[Service]
User=cinevault
WorkingDirectory=/opt/cinevault
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Restart=always
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now cinevault
sudo journalctl -u cinevault -f      # shows the one-time admin setup link
```

**HTTPS with Caddy.** Caddy gets and renews certificates automatically. Install it, then put this in `/etc/caddy/Caddyfile`:

```
watch.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

**Or with Nginx.** Keep `client_max_body_size` above the 8 MB upload chunk size:

```nginx
server {
    server_name watch.example.com;
    client_max_body_size 20m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 900s;
    }
}
```

### Option B: a Docker host

The included `Dockerfile` bundles ffmpeg. Mount a persistent volume at `/data` and set `PUBLIC_URL`, `TRUST_PROXY=true` and your `SMTP_*` variables.

```bash
docker build -t cinevault .
docker run -d -p 3000:3000 -v cinevault-data:/data -e PUBLIC_URL=https://watch.example.com -e TRUST_PROXY=true cinevault
```

### Behind Cloudflare

Uploads are sent in 8 MB pieces, so they work under Cloudflare's 100 MB request limit. Set `TRUST_PROXY=true`.

### Backups

- `npm run backup` writes a consistent copy of the database to `data/backups/`.
- Also copy `data/storage/` (your videos and images) somewhere safe, for example with `rsync` or your host's snapshots.

---

## Before you launch

- Set `PUBLIC_URL` to your domain and serve the site over **HTTPS**.
- Configure **SMTP** so password-reset emails arrive, and use **Admin › Settings › Send test** to check.
- Remove the demo content (**Admin › Settings › Remove demo content**).
- Review the **Privacy policy** and **Terms** templates (**Admin › Settings › Pages**) with a legal adviser.
- Upload only content you have the rights to stream and, where enabled, to offer for download.

## Security measures

- Passwords are hashed with scrypt.
- Sessions use random tokens stored hashed, in HttpOnly cookies. Admin sessions use a separate cookie scoped to `/admin` and expire after 2 idle hours.
- Every state-changing request is checked for CSRF and for a same-site origin.
- Logins, sign-ups, password resets, contact messages, reviews and downloads are rate limited.
- Uploads are validated by their file content, not their name, and checked with ffprobe. They are stored outside the web root under random names and served with `nosniff` and a sandbox policy.
- A strict Content Security Policy is applied: no inline scripts, and all output is escaped.
- Role-based access is enforced on every admin page and API route. Admin credentials never appear in front-end code. The first admin is created via a one-time setup link or the command line.
- Password-reset links are single-use, expire after one hour, and sign out every other session.

## Limits worth knowing

- **Streaming format.** Videos are delivered as MP4 files over HTTP range requests, with several quality files and automatic switching between them. That works in every modern browser and on any web server or CDN. It is not HLS segment-by-segment adaptive streaming.
- **One server.** The SQLite database and local disk storage comfortably serve a single server with thousands of members. For very large audiences you would move video files to object storage (Cloudflare R2 or S3) behind a CDN, and the database to PostgreSQL. All storage access goes through `src/lib/media.js`, and all SQL through `src/db.js`.
- **Downloads.** Downloaded files are ordinary MP4 files with no DRM. Offer downloads only where your licences allow it.

## Development

```bash
npm run dev        # restarts on code changes
npm test           # 24 end-to-end tests over real HTTP (needs ffmpeg for one of them)
```

```
server.js              entry point: routing, security headers, CSRF, errors
src/config.js          settings from environment / .env
src/db.js              SQLite schema and migrations
src/lib/               http, security, media (uploads, streaming), ffmpeg jobs, email, templating
src/services/          auth/sessions, catalogue queries, settings, notifications, download tracking
src/routes/            public pages, member API, media delivery, admin
src/views/             server-rendered HTML
public/                CSS, JavaScript (site, player, admin), fonts, icons
scripts/               create-admin, seed-demo, backup-db
demo/                  demo catalogue, original artwork, sample clips and subtitles
test/                  end-to-end tests
```

Fonts: Cormorant Garamond and Jost, both under the SIL Open Font License (licences in `public/fonts/`). Demo titles, people and artwork are fictional and were made for this project.
