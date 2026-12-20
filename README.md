# ytm-rs Now Playing Widget for iCUE

A now-playing widget for iCUE Xeneon Edge. It reads ytm-rs over the Stream Deck WebSocket and shows title, artist, album, cover art, playback state, and progress, with synchronized lyrics.

## Features

- **ytm-rs integration** — Now-playing data and media controls come from ytm-rs's Stream Deck WebSocket. The snapshot includes the YouTube video id, which is used for lyrics lookup.
- **Lyrics, in order** — Unison TTML by video id, then Better Lyrics TTML (song, artist, album, duration, and video id), then LRCLib LRC.
- **Unison credit** — When Unison supplies the lyrics, the credit sits after the last line: "Lyrics from Unison" and the submitter, both linked.
- **Instrumental tracks** — Shows "Instrumental" when none of the sources has lyrics.
- **Media controls** — Shuffle, previous, play/pause, next, repeat, and the lyrics toggle are sent to ytm-rs.
- **Xeneon Edge layouts** — S, M, L, and XL, horizontal and vertical. Long titles scroll. Lyrics-view controls and cover art match the now-playing scale on the wide slots.
- **Customizable** — Text color, accent color, background color, background image, glass blur, transparency, album art, lyrics, scrolling ticker, and refresh rate.

## Requirements

- **iCUE** with Xeneon Edge display
- **ytm-rs** running with **Settings › Connections › Stream Deck controls** enabled
- **Local WebSocket proxy** (`proxy.py`) — Required because ytm-rs rejects WebSocket connections with browser `Origin` headers

## Installation

### 1. Install the Python proxy

The proxy is required. ytm-rs rejects any WebSocket handshake that includes an `Origin` header, and iCUE always sends one. Better Lyrics also does not send CORS headers the widget can read. Unison and LRCLib are proxied on the same port so lyrics stay on one local host.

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
- `http://127.0.0.1:26542/unison` → forwards to `https://unison.betterlyrics.org`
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
│   ├── widget.svg          # Widget icon
│   └── fonts/              # Bundled Lato (OFL)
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
- **[Unison](https://unison.betterlyrics.org/)** — Community-synced lyrics, looked up by YouTube video id. First lyrics source. The widget credits Unison and the submitter in the lyrics view.
- **[Better Lyrics](https://better-lyrics.boidu.dev/) / [BetterLyrics API](https://docs.betterlyrics.org/)** — Syllable-synced TTML fallback (`api.betterlyrics.org`). The widget sends the video id as `v` when it has one.
- **[LRCLib](https://lrclib.net/)** — Synced LRC fallback (`lrclib.net/api/search`) when Unison and Better Lyrics have no TTML.
- **[Braccato](https://github.com/better-lyrics/braccato)** — The synchronized lyrics web component (`@braccato/core`, `@braccato/parsers`) used to render lyrics with syllable-level highlighting.
- **[Lato](https://fonts.google.com/specimen/Lato)** by Łukasz Dziedzic — Bundled locally under the SIL Open Font License. See `resources/fonts/OFL.txt`.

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

This is a third-party widget for iCUE and ytm-rs. It is not officially affiliated with Corsair, ytm-rs, Better Lyrics, or Unison. Use at your own risk.