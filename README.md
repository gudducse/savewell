# Savewell

Save long-form videos, shorts, reels, music tracks, and full-resolution photos from any device — Mac, iPhone, and Android.

## Features

- **Four dedicated sections:** Videos, Shorts & Reels, Music & Audio, and Photos & Images
- **Fetch then Download:** Preview metadata, thumbnails, and quality options before downloading with a live progress bar (`%`, size, speed, and cancel)
- **Timezone-aware themes:** Automatic Light (`06:00–18:59`) and Dark (`19:00–05:59`) themes with manual toggle
- **Zero-memory session history:** Downloads stay visible while you use the page and clear automatically when you click **Clear** or refresh
- **Phone & PWA support:** Installable on iPhone Safari and Android Chrome with Android Share Target and built-in QR code pairing
- **Security hardened:** Strict SSRF validation (including IPv6 & redirect hops), security headers, CSP, rate limiting, and `yt-dlp` process cleanup

## Run locally

```bash
npm install
npm start
```

For YouTube, Instagram, TikTok, SoundCloud, X, and MP3/WAV conversion, install `yt-dlp` and `ffmpeg`:

```bash
brew install yt-dlp ffmpeg
```

## Deploy with Docker / Fly.io

A ready-to-use `Dockerfile` (with `yt-dlp` and `ffmpeg` pre-installed) and `fly.toml` are included:

```bash
flyctl auth login
flyctl deploy
```

> Please only download content you own or have permission to save.
