const express = require('express');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { Readable } = require('stream');
const QRCode = require('qrcode');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILESIZE = process.env.MAX_FILESIZE || '500M';
const DOWNLOAD_TIMEOUT_MS = Number(process.env.DOWNLOAD_TIMEOUT_MS) || 5 * 60 * 1000;

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

// Lightweight in-memory per-IP rate limiter
function createRateLimiter(maxRequests, windowMs) {
  const buckets = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (now >= entry.resetAt) buckets.delete(key);
    }
  }, windowMs).unref();

  return (req, res, next) => {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count++;
    if (entry.count > maxRequests) {
      return res.status(429).json({
        ok: false,
        error: 'Too many requests. Please wait a moment and try again.',
      });
    }
    next();
  };
}

const inspectLimiter = createRateLimiter(30, 60 * 1000);
const downloadLimiter = createRateLimiter(15, 60 * 1000);
const qrLimiter = createRateLimiter(30, 60 * 1000);

function getLocalNetworkUrls() {
  const urls = [];
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${PORT}`);
      }
    }
  }
  return urls;
}

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json');
    }
  },
}));

// ---------------------------------------------------------------------------
// Engine detection (yt-dlp & ffmpeg)
// ---------------------------------------------------------------------------
let engineStatus = {
  ytDlp: { available: false, path: null, version: null },
  ffmpeg: { available: false, path: null, version: null },
  checkedAt: null,
};

function findBinary(name) {
  return new Promise((resolve) => {
    const candidates = [
      name,
      `/opt/homebrew/bin/${name}`,
      `/usr/local/bin/${name}`,
      path.join(os.homedir(), '.local/bin', name),
      path.join(os.homedir(), 'Library/Python/3.9/bin', name),
      path.join(os.homedir(), 'Library/Python/3.11/bin', name),
      path.join(os.homedir(), 'Library/Python/3.12/bin', name),
      path.join(os.homedir(), 'Library/Python/3.13/bin', name),
    ];

    const tryNext = (idx) => {
      if (idx >= candidates.length) return resolve(null);
      const bin = candidates[idx];
      execFile(bin, ['--version'], { timeout: 5000 }, (err, stdout) => {
        if (!err && stdout) {
          const version = stdout.toString().split('\n')[0].trim().slice(0, 64);
          return resolve({ path: bin, version });
        }
        tryNext(idx + 1);
      });
    };

    tryNext(0);
  });
}

async function refreshEngineStatus() {
  const [ytDlp, ffmpeg] = await Promise.all([
    findBinary('yt-dlp'),
    findBinary('ffmpeg'),
  ]);
  engineStatus = {
    ytDlp: ytDlp ? { available: true, ...ytDlp } : { available: false, path: null, version: null },
    ffmpeg: ffmpeg ? { available: true, ...ffmpeg } : { available: false, path: null, version: null },
    checkedAt: new Date().toISOString(),
  };
  return engineStatus;
}

// ---------------------------------------------------------------------------
// Security & URL helpers
// ---------------------------------------------------------------------------
function isPrivateIp(ip) {
  if (!ip) return true;
  const clean = String(ip).replace(/^\[|\]$/g, '').trim();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 0) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true; // CGNAT / Tailscale
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true; // Link-local / cloud metadata
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) return true; // Benchmark
    if (parts[0] >= 224) return true; // Multicast & reserved
    return false;
  }
  if (net.isIPv6(clean)) {
    const normalized = clean.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
    if (normalized.startsWith('ff')) return true; // Multicast
    if (normalized.startsWith('::ffff:')) {
      return isPrivateIp(normalized.slice(7));
    }
    return false;
  }
  return true;
}

async function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Please enter a valid web address starting with https://');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// links are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname.endsWith('.localhost')) {
    throw new Error('Local or private network URLs are not allowed.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error('Private IP addresses are not allowed.');
    }
  } else {
    let addresses;
    try {
      addresses = await dns.lookup(hostname, { all: true });
    } catch {
      throw new Error('Could not resolve that domain name. Check the link and try again.');
    }
    if (!addresses || addresses.length === 0) {
      throw new Error('Could not resolve that domain name.');
    }
    for (const addr of addresses) {
      if (isPrivateIp(addr.address)) {
        throw new Error('This domain resolves to a private network address.');
      }
    }
  }
  return parsed.toString();
}

async function safeFetch(url, options = {}, maxRedirects = 4, timeoutMs = 15000) {
  let currentUrl = await validatePublicUrl(url);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(currentUrl, {
      ...options,
      redirect: 'manual',
      signal: options.signal || AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      const nextUrl = new URL(loc, currentUrl).toString();
      currentUrl = await validatePublicUrl(nextUrl);
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects while fetching this link.');
}

function sanitizeFilename(name, ext) {
  const base = String(name || 'savewell-download')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'savewell-download';
  const cleanExt = ext ? `.${String(ext).replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}` : '';
  if (cleanExt && base.toLowerCase().endsWith(cleanExt)) return base;
  return `${base}${cleanExt}`;
}

function contentDispositionHeader(filename) {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '');
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function classifyUrl(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return { section: 'videos', platform: 'Web', isDirect: false, directKind: null };
  }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const pathname = u.pathname.toLowerCase();

  // Direct file extensions
  const extMatch = pathname.match(/\.([a-z0-9]{2,5})$/);
  const ext = extMatch ? extMatch[1] : '';
  const imageExts = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp'];
  const audioExts = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac', 'opus'];
  const videoExts = ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi'];

  if (imageExts.includes(ext)) {
    return { section: 'photos', platform: 'Direct Image', isDirect: true, directKind: 'image', ext };
  }
  if (audioExts.includes(ext)) {
    return { section: 'music', platform: 'Direct Audio', isDirect: true, directKind: 'audio', ext };
  }
  if (videoExts.includes(ext)) {
    return { section: 'videos', platform: 'Direct Video', isDirect: true, directKind: 'video', ext };
  }

  // Shorts & Reels
  if ((host.includes('youtube.com') || host.includes('youtu.be')) && pathname.includes('/shorts/')) {
    return { section: 'shorts', platform: 'YouTube Shorts', isDirect: false, directKind: null };
  }
  if (host.includes('tiktok.com') || host.includes('vm.tiktok.com')) {
    return { section: 'shorts', platform: 'TikTok', isDirect: false, directKind: null };
  }
  if (host.includes('instagram.com')) {
    if (pathname.includes('/reel/') || pathname.includes('/reels/')) {
      return { section: 'shorts', platform: 'Instagram Reels', isDirect: false, directKind: null };
    }
    if (pathname.includes('/p/') || pathname.includes('/stories/')) {
      return { section: 'photos', platform: 'Instagram', isDirect: false, directKind: null };
    }
    return { section: 'shorts', platform: 'Instagram', isDirect: false, directKind: null };
  }
  if (host.includes('facebook.com') && (pathname.includes('/reel/') || pathname.includes('/share/r/'))) {
    return { section: 'shorts', platform: 'Facebook Reels', isDirect: false, directKind: null };
  }
  if (host.includes('snapchat.com') && pathname.includes('/spotlight/')) {
    return { section: 'shorts', platform: 'Snapchat Spotlight', isDirect: false, directKind: null };
  }

  // Music
  if (host.includes('music.youtube.com')) {
    return { section: 'music', platform: 'YouTube Music', isDirect: false, directKind: null };
  }
  if (host.includes('soundcloud.com')) {
    return { section: 'music', platform: 'SoundCloud', isDirect: false, directKind: null };
  }
  if (host.includes('bandcamp.com')) {
    return { section: 'music', platform: 'Bandcamp', isDirect: false, directKind: null };
  }
  if (host.includes('mixcloud.com')) {
    return { section: 'music', platform: 'Mixcloud', isDirect: false, directKind: null };
  }
  if (host.includes('open.spotify.com')) {
    return { section: 'music', platform: 'Spotify', isDirect: false, directKind: null };
  }

  // Photos
  if (host.includes('pinterest.') || host.includes('pin.it')) {
    return { section: 'photos', platform: 'Pinterest', isDirect: false, directKind: null };
  }
  if (host.includes('unsplash.com') || host.includes('images.unsplash.com')) {
    return { section: 'photos', platform: 'Unsplash', isDirect: false, directKind: null };
  }
  if (host.includes('pexels.com') || host.includes('images.pexels.com')) {
    return { section: 'photos', platform: 'Pexels', isDirect: false, directKind: null };
  }
  if (host.includes('imgur.com') || host.includes('i.redd.it')) {
    return { section: 'photos', platform: host.includes('redd.it') ? 'Reddit Image' : 'Imgur', isDirect: false, directKind: null };
  }

  // Videos
  if (host.includes('youtube.com') || host === 'youtu.be') {
    return { section: 'videos', platform: 'YouTube', isDirect: false, directKind: null };
  }
  if (host.includes('vimeo.com')) {
    return { section: 'videos', platform: 'Vimeo', isDirect: false, directKind: null };
  }
  if (host.includes('dailymotion.com') || host.includes('dai.ly')) {
    return { section: 'videos', platform: 'Dailymotion', isDirect: false, directKind: null };
  }
  if (host.includes('twitch.tv')) {
    return { section: 'videos', platform: 'Twitch', isDirect: false, directKind: null };
  }
  if (host.includes('x.com') || host.includes('twitter.com')) {
    return { section: 'videos', platform: 'X (Twitter)', isDirect: false, directKind: null };
  }
  if (host.includes('reddit.com') || host.includes('v.redd.it')) {
    return { section: 'videos', platform: 'Reddit', isDirect: false, directKind: null };
  }
  if (host.includes('facebook.com') || host.includes('fb.watch')) {
    return { section: 'videos', platform: 'Facebook', isDirect: false, directKind: null };
  }

  return { section: 'videos', platform: host, isDirect: false, directKind: null };
}

function formatDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return null;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = Math.floor(n % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function extractMetaTag(html, keys) {
  for (const key of keys) {
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i'),
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m && m[1]) return decodeHtmlEntities(m[1].trim());
    }
  }
  return null;
}

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function runYtDlpJson(url) {
  return new Promise((resolve, reject) => {
    const args = [
      '-J',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout', '20',
      '--',
      url,
    ];
    execFile(
      engineStatus.ytDlp.path,
      args,
      { timeout: 35000, maxBuffer: 15 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').toString().trim();
          return reject(new Error(cleanYtDlpError(msg)));
        }
        try {
          resolve(JSON.parse(stdout.toString()));
        } catch {
          reject(new Error('Received unreadable metadata from yt-dlp.'));
        }
      }
    );
  });
}

function cleanYtDlpError(raw) {
  const text = String(raw || '');
  if (/Private video|members-only|Sign in|login required|cookies/i.test(text)) {
    return 'The source platform rejected this request. The post may be private, require sign-in, or block downloads from this server. Try a public post or run Savewell on your own machine; Savewell does not use your browser sign-in.';
  }
  if (/Unsupported URL/i.test(text)) {
    return 'This URL is not directly supported by the downloader.';
  }
  if (/Video unavailable|has been removed|does not exist|404/i.test(text)) {
    return 'This media appears to be unavailable or deleted.';
  }
  if (/DRM/i.test(text)) {
    return 'This content is DRM-protected and cannot be downloaded.';
  }
  const firstLine = text.split('\n').filter((l) => l.includes('ERROR:'))[0] || text.split('\n')[0];
  return firstLine.replace(/^ERROR:\s*/i, '').slice(0, 220) || 'Could not inspect this link.';
}

function buildQualityOptions(info, section) {
  if (section === 'photos') {
    return [
      { id: 'original', label: 'Original', detail: 'Full resolution', kind: 'photo' },
    ];
  }
  if (section === 'music') {
    const canConvert = engineStatus.ffmpeg.available;
    return [
      { id: 'mp3-320', label: canConvert ? 'MP3 · 320k' : 'Best Audio', detail: canConvert ? 'High quality audio' : 'Original stream (M4A/WebM)', kind: 'audio', ext: canConvert ? 'mp3' : 'm4a' },
      ...(canConvert ? [
        { id: 'mp3-192', label: 'MP3 · 192k', detail: 'Balanced size', kind: 'audio', ext: 'mp3' },
        { id: 'm4a', label: 'M4A', detail: 'Apple / mobile friendly', kind: 'audio', ext: 'm4a' },
        { id: 'wav', label: 'WAV', detail: 'Uncompressed', kind: 'audio', ext: 'wav' },
      ] : []),
    ];
  }

  const formats = Array.isArray(info?.formats) ? info.formats : [];
  const heights = [...new Set(
    formats
      .filter((f) => f.vcodec && f.vcodec !== 'none' && Number(f.height) > 0)
      .map((f) => Number(f.height))
  )].sort((a, b) => b - a);

  const options = [
    { id: 'best', label: 'Best HD', detail: section === 'shorts' ? 'Original vertical quality' : 'Highest available quality', kind: 'video', ext: 'mp4' },
  ];

  const targets = section === 'shorts' ? [1080, 720, 480] : [2160, 1440, 1080, 720, 480, 360];
  for (const h of targets) {
    if (heights.some((avail) => avail >= h - 40 && avail <= h + 80)) {
      const label = h >= 2160 ? '4K (2160p)' : h >= 1440 ? '2K (1440p)' : `${h}p`;
      options.push({ id: `h-${h}`, label, detail: 'MP4 video', kind: 'video', ext: 'mp4' });
    }
  }

  if (section !== 'photos') {
    options.push({
      id: 'mp3-320',
      label: engineStatus.ffmpeg.available ? 'Audio only (MP3)' : 'Audio only',
      detail: 'Extract soundtrack',
      kind: 'audio',
      ext: engineStatus.ffmpeg.available ? 'mp3' : 'm4a',
    });
  }

  return options;
}

// ---------------------------------------------------------------------------
// API Routes
// ---------------------------------------------------------------------------
app.get('/api/health', async (_req, res) => {
  const status = await refreshEngineStatus();
  res.json({
    ok: true,
    engine: status,
    networkUrls: getLocalNetworkUrls(),
  });
});

app.get('/api/qr', qrLimiter, async (req, res) => {
  try {
    const urls = getLocalNetworkUrls();
    const candidate = String(req.query.url || urls[0] || `http://localhost:${PORT}`).trim();
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return res.status(400).json({ ok: false, error: 'Invalid URL for QR code.' });
    }
    const svg = await QRCode.toString(parsed.toString(), {
      type: 'svg',
      margin: 1,
      width: 220,
      color: { dark: '#161614', light: '#ffffff' },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'no-store');
    res.send(svg);
  } catch {
    res.status(400).json({ ok: false, error: 'Could not generate QR code.' });
  }
});

app.post('/api/inspect', inspectLimiter, async (req, res) => {
  try {
    const rawUrl = req.body?.url;
    const requestedSection = req.body?.section || 'auto';
    const url = await validatePublicUrl(rawUrl);
    await refreshEngineStatus();

    const detected = classifyUrl(url);
    const activeSection = ['videos', 'shorts', 'music', 'photos'].includes(requestedSection)
      ? requestedSection
      : detected.section;

    // 1. Direct media files (works everywhere with zero external tools)
    if (detected.isDirect) {
      let contentLength = null;
      let contentType = null;
      try {
        const headRes = await safeFetch(url, {
          method: 'HEAD',
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Savewell/1.0)' },
        }, 4, 10000);
        contentLength = headRes.headers.get('content-length');
        contentType = headRes.headers.get('content-type');
      } catch {
        // Proceed with URL-based metadata
      }
      const pathname = new URL(url).pathname;
      const baseName = decodeURIComponent(path.basename(pathname) || 'media');
      const title = baseName.replace(/\.[^.]+$/, '') || 'Direct Media';
      const ext = detected.ext || (contentType ? contentType.split('/')[1]?.split(';')[0] : 'bin');

      return res.json({
        ok: true,
        source: 'direct',
        url,
        section: activeSection,
        detectedSection: detected.section,
        platform: detected.platform,
        title,
        author: new URL(url).hostname.replace(/^www\./, ''),
        duration: null,
        sizeLabel: formatBytes(contentLength),
        thumbnail: detected.directKind === 'image' ? `/api/thumbnail?url=${encodeURIComponent(url)}` : null,
        previewType: detected.directKind,
        directExt: ext,
        mediaItems: detected.directKind === 'image' ? [{ url, title, ext }] : [],
        options: [
          {
            id: 'original',
            label: `Original ${ext.toUpperCase()}`,
            detail: formatBytes(contentLength) || 'Direct file stream',
            kind: detected.directKind,
            ext,
          },
        ],
      });
    }

    // 2. Multi-platform inspection via yt-dlp when installed
    if (engineStatus.ytDlp.available) {
      try {
        const info = await runYtDlpJson(url);
        const isVertical = Number(info.height) > Number(info.width) && Number(info.duration || 0) <= 180;
        const resolvedSection =
          requestedSection !== 'auto'
            ? activeSection
            : detected.section === 'videos' && isVertical
              ? 'shorts'
              : detected.section;

        // If playlist/carousel of entries (e.g., Instagram photo carousel)
        const entries = Array.isArray(info.entries) ? info.entries.filter(Boolean) : null;
        const mediaItems = [];
        if (entries && entries.length > 0 && resolvedSection === 'photos') {
          for (const item of entries.slice(0, 20)) {
            const imgUrl = item.url || item.thumbnail;
            if (imgUrl) {
              mediaItems.push({
                url: imgUrl,
                title: item.title || info.title || 'Photo',
                ext: item.ext || 'jpg',
              });
            }
          }
        }

        const thumb = info.thumbnail || (info.thumbnails?.slice(-1)[0]?.url) || null;
        const estBytes = info.filesize || info.filesize_approx || null;

        return res.json({
          ok: true,
          source: 'yt-dlp',
          url,
          section: resolvedSection,
          detectedSection: detected.section,
          platform: info.extractor_key || detected.platform,
          title: info.title || 'Untitled media',
          author: info.uploader || info.channel || info.creator || new URL(url).hostname.replace(/^www\./, ''),
          duration: formatDuration(info.duration),
          sizeLabel: formatBytes(estBytes),
          thumbnail: thumb ? `/api/thumbnail?url=${encodeURIComponent(thumb)}` : null,
          previewType: resolvedSection === 'shorts' ? 'short' : resolvedSection === 'music' ? 'audio' : resolvedSection === 'photos' ? 'image' : 'video',
          mediaItems,
          options: buildQualityOptions(info, resolvedSection),
        });
      } catch (ytErr) {
        // For photo pages (e.g. Pinterest / Unsplash / generic webpages), fall through to OpenGraph extraction
        if (detected.section !== 'photos') {
          return res.status(422).json({ ok: false, error: ytErr.message });
        }
      }
    }

    // 3. OpenGraph / HTML fallback (great for photos, articles, Unsplash, Pinterest, or direct embeds)
    const pageRes = await safeFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,image/*',
      },
    }, 4, 15000);
    const cType = (pageRes.headers.get('content-type') || '').toLowerCase();

    // If URL actually returned an image/video/audio directly despite no file extension (e.g. Unsplash CDN)
    if (cType.startsWith('image/') || cType.startsWith('video/') || cType.startsWith('audio/')) {
      const kind = cType.split('/')[0];
      const ext = (cType.split('/')[1] || 'bin').split(';')[0].replace('jpeg', 'jpg');
      return res.json({
        ok: true,
        source: 'direct',
        url,
        section: kind === 'image' ? 'photos' : kind === 'audio' ? 'music' : activeSection,
        detectedSection: kind === 'image' ? 'photos' : kind === 'audio' ? 'music' : 'videos',
        platform: detected.platform,
        title: `${detected.platform} ${kind}`,
        author: new URL(url).hostname.replace(/^www\./, ''),
        duration: null,
        sizeLabel: formatBytes(pageRes.headers.get('content-length')),
        thumbnail: kind === 'image' ? `/api/thumbnail?url=${encodeURIComponent(url)}` : null,
        previewType: kind,
        directExt: ext,
        mediaItems: kind === 'image' ? [{ url, title: `${detected.platform} photo`, ext }] : [],
        options: [
          { id: 'original', label: `Original ${ext.toUpperCase()}`, detail: 'Full quality', kind, ext },
        ],
      });
    }

    if (cType.includes('text/html')) {
      const html = (await pageRes.text()).slice(0, 250000);
      const ogTitle = extractMetaTag(html, ['og:title', 'twitter:title']) || (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || 'Media');
      const ogImage = extractMetaTag(html, ['og:image', 'twitter:image', 'twitter:image:src']);
      const ogVideo = extractMetaTag(html, ['og:video:secure_url', 'og:video', 'twitter:player:stream']);
      const ogSite = extractMetaTag(html, ['og:site_name']) || detected.platform;

      if (ogVideo && (activeSection === 'videos' || activeSection === 'shorts')) {
        const resolvedVideo = new URL(ogVideo, url).toString();
        const resolvedThumb = ogImage ? new URL(ogImage, url).toString() : null;
        return res.json({
          ok: true,
          source: 'opengraph',
          url,
          directUrl: resolvedVideo,
          section: activeSection,
          detectedSection: detected.section,
          platform: ogSite,
          title: ogTitle,
          author: new URL(url).hostname.replace(/^www\./, ''),
          duration: null,
          sizeLabel: null,
          thumbnail: resolvedThumb ? `/api/thumbnail?url=${encodeURIComponent(resolvedThumb)}` : null,
          previewType: activeSection === 'shorts' ? 'short' : 'video',
          options: [{ id: 'original', label: 'Original MP4', detail: 'Embedded video stream', kind: 'video', ext: 'mp4' }],
        });
      }

      if (ogImage && (activeSection === 'photos' || !engineStatus.ytDlp.available)) {
        const resolvedPhoto = new URL(ogImage, url).toString();
        if (activeSection === 'photos' || detected.section === 'photos') {
          return res.json({
            ok: true,
            source: 'opengraph',
            url,
            directUrl: resolvedPhoto,
            section: 'photos',
            detectedSection: 'photos',
            platform: ogSite,
            title: ogTitle,
            author: new URL(url).hostname.replace(/^www\./, ''),
            duration: null,
            sizeLabel: null,
            thumbnail: `/api/thumbnail?url=${encodeURIComponent(resolvedPhoto)}`,
            previewType: 'image',
            mediaItems: [{ url: resolvedPhoto, title: ogTitle, ext: 'jpg' }],
            options: [{ id: 'original', label: 'Original Image', detail: 'Highest page image', kind: 'photo', ext: 'jpg' }],
          });
        }
      }
    }

    if (!engineStatus.ytDlp.available) {
      return res.status(503).json({
        ok: false,
        code: 'ENGINE_MISSING',
        error: 'To download from YouTube, Instagram, TikTok, SoundCloud, or X, install yt-dlp on this machine (e.g. brew install yt-dlp ffmpeg). Direct image, video, and audio links already work right now.',
      });
    }

    return res.status(422).json({
      ok: false,
      error: 'No downloadable media was found at that link. Try a direct post, video, track, or image URL.',
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Could not inspect URL.' });
  }
});

const ALLOWED_THUMB_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
]);

app.get('/api/thumbnail', async (req, res) => {
  try {
    const target = await validatePublicUrl(req.query.url);
    const upstream = await safeFetch(target, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8',
      },
    }, 4, 12000);
    if (!upstream.ok || !upstream.body) return res.status(404).end();
    const ct = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_THUMB_TYPES.has(ct)) return res.status(415).end();
    res.setHeader('Content-Type', ct);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    Readable.fromWeb(upstream.body).pipe(res);
  } catch {
    res.status(400).end();
  }
});

app.get('/api/download', downloadLimiter, async (req, res) => {
  let tmpDir = null;
  let activeProc = null;
  const cleanup = () => {
    if (activeProc && !activeProc.killed) {
      try { activeProc.kill('SIGKILL'); } catch {}
      activeProc = null;
    }
    if (tmpDir) {
      fs.rm(tmpDir, { recursive: true, force: true }, () => {});
      tmpDir = null;
    }
  };
  res.on('close', cleanup);

  try {
    const rawUrl = req.query.url;
    const directUrl = req.query.directUrl;
    const quality = String(req.query.quality || 'best');
    const title = String(req.query.title || 'savewell-media');
    const extHint = String(req.query.ext || '').replace(/[^a-z0-9]/gi, '').toLowerCase();

    const targetUrl = await validatePublicUrl(directUrl || rawUrl);
    const detected = classifyUrl(targetUrl);

    // Direct stream download (images, direct mp4/mp3/wav, OpenGraph directUrl)
    if (directUrl || detected.isDirect || quality === 'original') {
      const upstream = await safeFetch(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        },
      }, 4, 30000);
      if (!upstream.ok || !upstream.body) {
        return res.status(502).json({ ok: false, error: 'Source server refused the download.' });
      }
      const cType = (upstream.headers.get('content-type') || 'application/octet-stream').split(';')[0];
      const guessedExt = extHint || detected.ext || (cType.includes('/') ? cType.split('/')[1].replace('jpeg', 'jpg') : 'bin');
      const filename = sanitizeFilename(title, guessedExt);
      res.setHeader('Content-Type', cType === 'image/svg+xml' ? 'application/octet-stream' : cType);
      res.setHeader('Content-Disposition', contentDispositionHeader(filename));
      res.setHeader('X-Suggested-Filename', encodeURIComponent(filename));
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      return Readable.fromWeb(upstream.body).pipe(res);
    }

    // Platform download via yt-dlp
    await refreshEngineStatus();
    if (!engineStatus.ytDlp.available) {
      return res.status(503).json({
        ok: false,
        error: 'yt-dlp is not installed on this machine. Run `brew install yt-dlp ffmpeg` to enable platform downloads.',
      });
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `savewell-${crypto.randomBytes(6).toString('hex')}-`));
    const outTemplate = path.join(tmpDir, 'output.%(ext)s');
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--max-filesize', MAX_FILESIZE,
      '--socket-timeout', '20',
      '-o', outTemplate,
    ];

    if (engineStatus.ffmpeg.available) {
      args.push('--ffmpeg-location', path.dirname(engineStatus.ffmpeg.path));
    }

    const isAudio = quality.startsWith('mp3') || quality === 'm4a' || quality === 'wav';
    if (isAudio) {
      if (engineStatus.ffmpeg.available) {
        const audioFormat = quality.startsWith('mp3') ? 'mp3' : quality;
        const audioQuality = quality === 'mp3-192' ? '192K' : quality === 'mp3-320' ? '320K' : '0';
        args.push('-f', 'bestaudio/best', '-x', '--audio-format', audioFormat, '--audio-quality', audioQuality);
      } else {
        args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
      }
    } else if (quality.startsWith('h-')) {
      const h = Math.min(4320, Math.max(144, parseInt(quality.slice(2), 10) || 1080));
      if (engineStatus.ffmpeg.available) {
        args.push(
          '-f',
          `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`,
          '--merge-output-format',
          'mp4'
        );
      } else {
        args.push('-f', `best[height<=${h}][ext=mp4]/best[height<=${h}]/best`);
      }
    } else {
      if (engineStatus.ffmpeg.available) {
        args.push(
          '-f',
          'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best',
          '--merge-output-format',
          'mp4'
        );
      } else {
        args.push('-f', 'best[ext=mp4]/best');
      }
    }

    args.push('--', targetUrl);

    await new Promise((resolve, reject) => {
      const proc = spawn(engineStatus.ytDlp.path, args);
      activeProc = proc;
      let stderr = '';
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        reject(new Error('Download timed out on the server.'));
      }, DOWNLOAD_TIMEOUT_MS);

      proc.stderr.on('data', (chunk) => {
        if (stderr.length < 16384) stderr += chunk.toString();
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        activeProc = null;
        if (code === 0) return resolve();
        reject(new Error(cleanYtDlpError(stderr)));
      });
    });

    const files = fs.readdirSync(tmpDir).filter((f) => !f.endsWith('.part') && !f.endsWith('.ytdl'));
    if (!files.length) {
      throw new Error('Download finished without creating a media file.');
    }

    const filePath = path.join(tmpDir, files[0]);
    const actualExt = path.extname(files[0]).slice(1) || extHint || (isAudio ? 'mp3' : 'mp4');
    const filename = sanitizeFilename(title, actualExt);
    const stat = fs.statSync(filePath);

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', contentDispositionHeader(filename));
    res.setHeader('X-Suggested-Filename', encodeURIComponent(filename));

    const readStream = fs.createReadStream(filePath);
    readStream.on('close', cleanup);
    readStream.on('error', cleanup);
    readStream.pipe(res);
  } catch (err) {
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: err.message || 'Download failed.' });
    } else {
      res.end();
    }
  }
});

// Start server
refreshEngineStatus().then(() => {
  app.listen(PORT, HOST, () => {
    const lanUrls = getLocalNetworkUrls();
    console.log(`\n  Savewell is running:`);
    console.log(`  - Local:  http://localhost:${PORT}`);
    for (const u of lanUrls) {
      console.log(`  - Phone:  ${u}  (same Wi-Fi / hotspot)`);
    }
    console.log(`  yt-dlp: ${engineStatus.ytDlp.available ? `ready (${engineStatus.ytDlp.version})` : 'not installed (direct links & photos still work)'}`);
    console.log(`  ffmpeg: ${engineStatus.ffmpeg.available ? `ready` : 'not installed'}\n`);
  });
});
