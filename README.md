# ytm-rs Now Playing Widget for iCUE

A "now playing" widget for iCUE Xeneon Edge that connects directly to the ytm-rs Stream Deck WebSocket integration to display title, artist, album, cover art, playback state, and progress — with synchronized syllable-level lyrics fetched from the Better Lyrics API (with LRCLib fallback).

## Features

- **Direct ytm-rs integration** — Connects to ytm-rs's Stream Deck WebSocket (`ws://127.0.0.1:26540`) to get real-time now-playing data without browser media hijacking
- **Synchronized lyrics** — Displays TTML/LRC lyrics with syllable/line-level timing via the Better Lyrics API
- **LRCLib fallback** — Falls back to LRCLib when Better Lyrics doesn't have a song
- **Instrumental track support** — Displays "Instrumental" when neither source has lyrics
- **Media controls** — Shuffle, previous, play/pause, next, repeat, and lyrics toggle sent directly to ytm-rs
- **Responsive design** — Optimized for Xeneon Edge S, M, L, and XL sizes (horizontal & vertical)
- **Customizable** — Text color, accent color, background color, background image, glass blur, transparency, show/hide album art, show/hide lyrics, scrolling ticker, refresh rate

## Requirements

- **iCUE** with Xeneon Edge display
- **ytm-rs** running with **Settings › Connections › Stream Deck controls** enabled
- **Local WebSocket proxy** (`proxy.py`) — Required because ytm-rs rejects WebSocket connections with browser `Origin` headers

## Installation

### 1. Install the Python proxy

The proxy bypasses ytm-rs's `Origin: null` rejection and the Better Lyrics CORS restriction.

```bash
# Clone this repository
git clone https://github.com/slimshot/ytm-rs-icue-widget.git
cd ytm-rs-icue-widget/ytm-rs-proxy

# Install dependencies
pip install websockets

# Run the proxy
python proxy.py
```

The proxy listens on:
- `ws://127.0.0.1:26541` → forwards to `ws://127.0.0.1:26540` (ytm-rs WebSocket)
- `http://127.0.0.1:26542/getLyrics` → forwards to `https://api.betterlyrics.org/getLyrics`
- `http://127.0.0.1:26542/lrclib` → forwards to `https://lrclib.net/api/search`

### 2. Enable ytm-rs Stream Deck controls

1. Launch ytm-rs
2. Go to **Settings › Connections › Stream Deck controls**
3. Toggle it **On**
4. Confirm ytm-rs logs: `remote control on ws://127.0.0.1:26540`

### 3. Install the widget in iCUE

1. Open iCUE
2. Go to your Xeneon Edge device
3. Add a new widget
4. Import the packaged widget (or load `index.html` directly for development)

## Project Structure

```
ytm-rs-widget/
├── index.html              # Widget HTML entry point
├── manifest.json           # iCUE widget manifest
├── translation.json        # UI translation strings
├── resources/
│   └── widget.svg          # Widget icon
├── scripts/
│   └── ytm-rs.js           # Widget logic (WebSocket, lyrics API, controls)
├── styles/
│   └── ytm-rs.css          # Widget stylesheet
├── braccato/
│   ├── core/dist/          # Braccato lyrics renderer (@braccato/core)
│   └── parsers/dist/       # Braccato TTML/LRC parsers (@braccato/parsers)
└── README.md
```

## Attribution

This widget depends on the following projects:

- **[ytm-rs](https://github.com/grapedjuice/ytm-rs)** by grapedjuice — Provides the Stream Deck WebSocket integration that this widget connects to for now-playing data and media controls.
- **[Better Lyrics](https://better-lyrics.boidu.dev/) / [BetterLyrics API](https://docs.betterlyrics.org/)** — Provides the synchronized lyrics API (`api.betterlyrics.org`) used as the primary lyrics source.
- **[LRCLib](https://lrclib.net/)** — Provides the synchronized lyrics API fallback (`lrclib.net/api/search`) when Better Lyrics doesn't have a song.
- **[Braccato](https://github.com/better-lyrics/braccato)** — The synchronized lyrics web component (`@braccato/core`, `@braccato/parsers`) used to render lyrics with syllable-level highlighting.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.

## Development

The widget runs inside iCUE's widget webview. For browser testing, serve the widget directory via HTTP:

```bash
python -m http.server 8000
# Open http://localhost:8000/ytm-rs-widget/index.html
```

Note: `fetch()` and `WebSocket` calls from `file://` protocol are blocked by CORS. Use HTTP serving for browser testing.

## Disclaimer

This is a third-party widget for iCUE and ytm-rs. It is not officially affiliated with Corsair, ytm-rs, or Better Lyrics. Use at your own risk.