/*============================================================================
  ytm-rs Now Playing — iCUE Widget for Xeneon Edge
  Connects to ytm-rs Stream Deck WebSocket (ws://127.0.0.1:26540) and fetches
  synchronized lyrics from the Better Lyrics API (primary) with LRCLib fallback.
  Renders lyrics via Braccato (@braccato/core) with custom fallback renderer.
============================================================================*/

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const WS_URL = 'ws://127.0.0.1:26541';
const LYRICS_API_BASE = 'http://127.0.0.1:26542/getLyrics';
const LRCLIB_API_BASE = 'http://127.0.0.1:26542/lrclib';

// ---------------------------------------------------------------------------
// Braccato dynamic import state (element only — no parsers package)
// ---------------------------------------------------------------------------
let braccatoReady = false;
let braccatoLoadAttempted = false;
let braccatoLoadPromise = null;

async function ensureBraccato() {
  if (braccatoReady) return true;
  if (braccatoLoadAttempted) return false;
  braccatoLoadAttempted = true;
  try {
    console.log('ytm-rs: loading Braccato element...');
    await import("../braccato/core/dist/element.js");
    await customElements.whenDefined('braccato-lyrics');
    braccatoReady = true;
    console.log('ytm-rs: Braccato element loaded successfully');
    return true;
  } catch (e) {
    console.error('ytm-rs: Braccato load failed:', e);
    braccatoReady = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// iCUE property access helpers
// ---------------------------------------------------------------------------
function getIcueProperty(name) {
  if (typeof window !== 'undefined' && Object.prototype.hasOwnProperty.call(window, name)) {
    const value = window[name];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  try {
    const value = Function('return typeof ' + name + ' !== "undefined" ? ' + name + ' : undefined')();
    if (value !== undefined && value !== null && value !== '') return value;
  } catch (e) {}
  return undefined;
}

function clampRange(v, min, max, d) {
  v = Number(v);
  if (!Number.isFinite(v)) return d;
  return Math.max(min, Math.min(max, v));
}

// ---------------------------------------------------------------------------
// iCUE event binding (bare assignment — no var/let/const)
// ---------------------------------------------------------------------------
icueEvents = {
  onDataUpdated: onIcueDataUpdated,
  onICUEInitialized: onIcueInitialized
};

// ---------------------------------------------------------------------------
// Global state
// ---------------------------------------------------------------------------
let ws = null;
let wsConnected = false;
let wsEverConnected = false;
let wsReconnectTimer = null;
let currentSongKey = null;
let currentSnapshot = null;
let lyricsTimer = null;
let isLyricsView = false;
let isPlaying = false;
let position = 0;
let duration = 0;
let refreshRateHz = 1;
let showLyricsProp = true;
let showAlbumArtProp = true;
let tickerEnabledProp = true;
let lyricsData = null; // array of {begin, end, text, type}
let lyricsFetchingFor = null; // song key currently being fetched, to prevent duplicate calls

// ---------------------------------------------------------------------------
// DOM element refs
// ---------------------------------------------------------------------------
let $ = {};

function refs() {
  $ = {
    stateLoading: document.getElementById('stateLoading'),
    stateSetup: document.getElementById('stateSetup'),
    stateEmpty: document.getElementById('stateEmpty'),
    stateContent: document.getElementById('stateContent'),
    viewDefault: document.getElementById('viewDefault'),
    viewLyrics: document.getElementById('viewLyrics'),
    stateTextSetup: document.getElementById('stateTextSetup'),
    stateHint: document.getElementById('stateHint'),
    stateTextEmpty: document.getElementById('stateTextEmpty'),
    albumArt: document.getElementById('albumArt'),
    noArt: document.getElementById('noArt'),
    title: document.getElementById('title'),
    artist: document.getElementById('artist'),
    album: document.getElementById('album'),
    currentTime: document.getElementById('currentTime'),
    durationEl: document.getElementById('duration'),
    progressFill: document.getElementById('progressFill'),
    btnShuffle: document.getElementById('btnShuffle'),
    btnPrev: document.getElementById('btnPrev'),
    btnPlayPause: document.getElementById('btnPlayPause'),
    btnNext: document.getElementById('btnNext'),
    btnRepeat: document.getElementById('btnRepeat'),
    btnLyrics: document.getElementById('btnLyrics'),
    albumArtL: document.getElementById('albumArtL'),
    noArtL: document.getElementById('noArtL'),
    titleL: document.getElementById('titleL'),
    tickerTitleL: document.getElementById('tickerTitleL'),
    artistL: document.getElementById('artistL'),
    albumL: document.getElementById('albumL'),
    currentTimeL: document.getElementById('currentTimeL'),
    durationL: document.getElementById('durationL'),
    progressFillL: document.getElementById('progressFillL'),
    btnPrevL: document.getElementById('btnPrevL'),
    btnPlayPauseL: document.getElementById('btnPlayPauseL'),
    btnNextL: document.getElementById('btnNextL'),
    btnHideLyrics: document.getElementById('btnHideLyrics'),
    braccatoLyrics: document.getElementById('braccatoLyrics'),
    tickerTitle: document.getElementById('tickerTitle'),
    mainContent: document.getElementById('mainContent'),
    lyricsDisplay: document.getElementById('lyricsDisplay'),
    lyricsPlaceholder: document.getElementById('lyricsPlaceholder')
  };
}

// ---------------------------------------------------------------------------
// State management
// ---------------------------------------------------------------------------
function showState(stateName) {
  ['loading-state', 'error-state', 'empty-state', 'content'].forEach(function (s) {
    var el = document.querySelector('.' + s);
    if (el) el.classList.remove('visible');
  });
  var target = document.getElementById('state' + stateName.charAt(0).toUpperCase() + stateName.slice(1));
  if (target) target.classList.add('visible');
}

function showView(viewName) {
  if ($.viewDefault) {
    $.viewDefault.style.display = viewName === 'default' ? '' : 'none';
  }
  if ($.viewLyrics) {
    if (viewName === 'lyrics') {
      $.viewLyrics.classList.add('active');
      $.viewLyrics.style.display = 'flex';
    } else {
      $.viewLyrics.classList.remove('active');
      $.viewLyrics.style.display = 'none';
    }
  }
  isLyricsView = (viewName === 'lyrics');
  updateTickerVisibility();
  if ($.braccatoLyrics) {
    if (viewName === 'lyrics') {
      $.braccatoLyrics.currentTime = position;
      $.braccatoLyrics.playing = isPlaying;
    }
  }
}

function updateTickerVisibility() {
  var showDefaultTicker = !isLyricsView && tickerEnabledProp && currentSnapshot && currentSnapshot.title;
  var showLyricsTicker = isLyricsView && tickerEnabledProp && currentSnapshot && currentSnapshot.title;
  
  if ($.title) $.title.style.display = showDefaultTicker ? 'none' : '';
  if ($.tickerTitle) $.tickerTitle.style.display = showDefaultTicker ? '' : 'none';
  if ($.titleL) $.titleL.style.display = showLyricsTicker ? 'none' : '';
  if ($.tickerTitleL) $.tickerTitleL.style.display = showLyricsTicker ? '' : 'none';
  
  if ($.mainContent) {
    if (showDefaultTicker || showLyricsTicker) {
      $.mainContent.classList.add('ticker-visible');
      $.mainContent.classList.remove('ticker-hidden');
      if (!TickerTracker.isReady()) {
        var tickerId = showDefaultTicker ? 'tickerTitle' : 'tickerTitleL';
        var trackId = showDefaultTicker ? 'tickerTrack' : 'tickerTrackL';
        var textId = showDefaultTicker ? 'tickerText' : 'tickerTextL';
        TickerTracker.init(tickerId, trackId, textId);
      } else {
        var tickerId = showDefaultTicker ? 'tickerTitle' : 'tickerTitleL';
        TickerTracker.setText(currentSnapshot.title);
        TickerTracker.recalculate();
      }
    } else {
      $.mainContent.classList.remove('ticker-visible');
      $.mainContent.classList.add('ticker-hidden');
    }
  }
}

// ---------------------------------------------------------------------------
// Time formatting
// ---------------------------------------------------------------------------
function formatTime(seconds) {
  var s = Math.max(0, Math.floor(seconds));
  var m = Math.floor(s / 60);
  var rem = s % 60;
  return m + ':' + (rem < 10 ? '0' : '') + rem;
}

// ---------------------------------------------------------------------------
// WebSocket connection
// ---------------------------------------------------------------------------
function connectWebSocket() {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }

  try {
    ws = new WebSocket(WS_URL);
  } catch (e) {
    console.warn('ytm-rs: WebSocket creation failed:', e);
    scheduleReconnect();
    return;
  }

  ws.binaryType = 'blob';
  ws.onopen = function () {
    wsConnected = true;
    wsEverConnected = true;
    console.log('ytm-rs: WebSocket connected');
    schedulePositionTick();
    if (currentSnapshot) renderSnapshot(currentSnapshot);
  };

  ws.onclose = function () {
    wsConnected = false;
    ws = null;
    console.log('ytm-rs: WebSocket closed');
    if (wsEverConnected) {
      showState('empty');
    } else {
      showSetupPrompt();
    }
    scheduleReconnect();
  };

  ws.onerror = function (e) {
    console.warn('ytm-rs: WebSocket error:', e);
    wsConnected = false;
    if (!wsEverConnected) {
      showSetupPrompt();
    }
  };

  ws.onmessage = function (event) {
    try {
      var snap = JSON.parse(event.data);
      currentSnapshot = snap;
      renderSnapshot(snap);
    } catch (e) {
      console.warn('ytm-rs: failed to parse snapshot:', e);
    }
  };
}

function scheduleReconnect() {
  if (wsReconnectTimer) return;
  wsReconnectTimer = setTimeout(function () {
    wsReconnectTimer = null;
    connectWebSocket();
  }, 3000);
}

function sendCommand(cmd, value) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    console.warn('ytm-rs: WebSocket not open, cannot send command:', cmd);
    return;
  }
  var msg = { cmd: cmd };
  if (value !== undefined) msg.value = value;
  ws.send(JSON.stringify(msg));
}

// ---------------------------------------------------------------------------
// Position tick (1 Hz progress bar update)
// ---------------------------------------------------------------------------
function schedulePositionTick() {
  clearInterval(lyricsTimer);
  lyricsTimer = setInterval(function () {
    if (isPlaying) {
      position++;
      duration = currentSnapshot ? currentSnapshot.duration || 0 : 0;
      updateProgressBar();
      if ($.braccatoLyrics && isLyricsView && braccatoReady) {
        $.braccatoLyrics.currentTime = position;
        $.braccatoLyrics.playing = true;
      }
      if (!braccatoReady && isLyricsView) {
        renderCustomLyrics(position);
      }
    }
  }, 1000);
}

function updateProgressBar() {
  var pct = duration > 0 ? (position / duration) * 100 : 0;
  if ($.progressFill) $.progressFill.style.width = pct + '%';
  if ($.currentTime) $.currentTime.textContent = formatTime(position);
  if ($.durationEl) $.durationEl.textContent = formatTime(duration);
  if ($.progressFillL) $.progressFillL.style.width = pct + '%';
  if ($.currentTimeL) $.currentTimeL.textContent = formatTime(position);
  if ($.durationL) $.durationL.textContent = formatTime(duration);
}

// ---------------------------------------------------------------------------
// BetterLyrics API (primary) + LRCLib fallback
// ---------------------------------------------------------------------------
async function fetchLyrics(song, artist, album, dur) {
  if (!song || !artist) {
    console.log('ytm-rs: fetchLyrics skipped — missing song or artist');
    return;
  }
  console.log('ytm-rs: fetchLyrics called for:', song, '-', artist);
  var fetchKey = currentSongKey;

  // Prevent duplicate concurrent fetches for the same song.
  // toggleLyrics() can call fetchLyrics() while the renderSnapshot-triggered
  // fetch is still in flight (lyricsData is still null until the first call resolves).
  if (lyricsFetchingFor === currentSongKey) {
    console.log('ytm-rs: lyrics already fetching for', currentSongKey, '— skipping duplicate');
    return;
  }
  lyricsFetchingFor = currentSongKey;

  try {
    // 1. Try BetterLyrics first (primary source)
    var url = LYRICS_API_BASE +
      '?s=' + encodeURIComponent(song) +
      '&a=' + encodeURIComponent(artist) +
      '&al=' + encodeURIComponent(album || '') +
      '&d=' + Math.floor(dur || 0);
    console.log('ytm-rs: BetterLyrics URL:', url);

    var res = await fetch(url);
    if (fetchKey !== currentSongKey) {
      console.log('ytm-rs: BetterLyrics response for stale song key — ignoring');
      return;
    }
    console.log('ytm-rs: BetterLyrics response status:', res.status);

    if (res.status === 404) {
      console.log('ytm-rs: BetterLyrics returned 404 — falling back to LRCLib');
      await fetchLRCLib(song, artist, album, dur, fetchKey);
      return;
    }

    if (!res.ok) throw new Error('HTTP ' + res.status);

    var text = await res.text();
    console.log('ytm-rs: BetterLyrics response length:', text.length);
    var json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      console.warn('ytm-rs: BetterLyrics response is not valid JSON:', e);
      await fetchLRCLib(song, artist, album, dur, fetchKey);
      return;
    }

    var ttml = json.ttml || '';
    console.log('ytm-rs: BetterLyrics TTML length:', ttml.length);
    var parsed = parseTTML(ttml, dur);
    console.log('ytm-rs: parsed BetterLyrics lyrics lines:', parsed ? parsed.length : 0);

    if (parsed && parsed.length > 0) {
      setLyricsData(parsed);
      return;
    }

    // BetterLyrics returned 200 but no parsed lines — fall back to LRCLib
    console.log('ytm-rs: BetterLyrics returned no lyrics — falling back to LRCLib');
    await fetchLRCLib(song, artist, album, dur, fetchKey);
  } catch (e) {
    if (fetchKey !== currentSongKey) {
      console.log('ytm-rs: BetterLyrics error for stale song key — ignoring');
      return;
    }
    console.warn('ytm-rs: BetterLyrics fetch failed, falling back to LRCLib:', e);
    await fetchLRCLib(song, artist, album, dur, fetchKey);
  } finally {
    // Clear the in-progress flag only if we're still fetching for the same song
    // (the song may have changed while this fetch was in flight).
    if (lyricsFetchingFor === currentSongKey) {
      lyricsFetchingFor = null;
    }
  }
}

async function fetchLRCLib(song, artist, album, dur, fetchKey) {
  if (!fetchKey) fetchKey = currentSongKey;
  var url = LRCLIB_API_BASE +
    '?track_name=' + encodeURIComponent(song) +
    '&artist_name=' + encodeURIComponent(artist) +
    (album ? '&album_name=' + encodeURIComponent(album) : '') +
    (dur ? '&duration=' + Math.floor(dur) : '');
  console.log('ytm-rs: LRCLib URL:', url);

  try {
    var res = await fetch(url);
    if (fetchKey !== currentSongKey) {
      console.log('ytm-rs: LRCLib response for stale song key — ignoring');
      return;
    }
    console.log('ytm-rs: LRCLib response status:', res.status);
    if (res.status === 404) {
      console.log('ytm-rs: LRCLib returned 404 — no lyrics found, marking instrumental');
      setInstrumentalData(dur);
      return;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var results = await res.json();
    if (fetchKey !== currentSongKey) {
      console.log('ytm-rs: LRCLib result for stale song key — ignoring');
      return;
    }
    if (!results || !Array.isArray(results) || results.length === 0) {
      console.log('ytm-rs: LRCLib returned no results, marking instrumental');
      setInstrumentalData(dur);
      return;
    }
    var best = null;
    results.forEach(function (r) {
      if (!r.syncedLyrics) return;
      if (!best || (r.duration && dur && Math.abs(r.duration - dur) < Math.abs(best.duration - dur))) {
        best = r;
      }
    });
    if (!best) {
      console.log('ytm-rs: LRCLib has no lyrics for this song, marking instrumental');
      setInstrumentalData(dur);
      return;
    }
    console.log('ytm-rs: LRCLib selected result:', best.trackName, 'by', best.artistName,
      '(syncedLyrics length:', best.syncedLyrics.length, ')');
    var parsed = parseLRC(best.syncedLyrics, dur);
    console.log('ytm-rs: parsed LRCLib lyrics lines:', parsed ? parsed.length : 0);
    setLyricsData(parsed);
  } catch (e) {
    if (fetchKey !== currentSongKey) {
      console.log('ytm-rs: LRCLib error for stale song key — ignoring');
      return;
    }
    console.warn('ytm-rs: LRCLib fetch failed, showing no lyrics:', e);
    setLyricsData(null);
  }
}

function setLyricsData(parsed) {
  console.log('ytm-rs: setLyricsData called, parsed:', parsed ? parsed.length : 0, 'lines');
  if (parsed && parsed.length > 0) {
    lyricsData = parsed;
    var braccatoLines = parsed.map(function (line) {
      return {
        startTimeMs: Math.round(line.begin * 1000),
        durationMs: Math.round((line.end - line.begin) * 1000),
        words: line.text,
        isInstrumental: line.type === 'instrumental',
        parts: line.parts && line.parts.length > 0 ? line.parts : null
      };
    });
    if ($.braccatoLyrics) {
      $.braccatoLyrics.lyrics = braccatoLines;
      console.log('ytm-rs: set braccatoLyrics.lyrics with', braccatoLines.length, 'lines');
    }
    renderCustomLyrics(position);
  } else {
    lyricsData = null;
    if ($.braccatoLyrics) {
      $.braccatoLyrics.lyrics = null;
    }
    renderCustomLyrics(position);
  }
}

function setInstrumentalData(dur) {
  var durSec = dur || 0;
  if (durSec <= 0) durSec = 300; // fallback 5 minutes
  console.log('ytm-rs: setting instrumental track for', durSec, 'seconds');
  lyricsData = [{
    begin: 0,
    end: durSec,
    text: '(Instrumental)',
    type: 'instrumental'
  }];
  if ($.braccatoLyrics) {
    $.braccatoLyrics.lyrics = [{
      startTimeMs: 0,
      durationMs: durSec * 1000,
      words: '(Instrumental)',
      isInstrumental: true
    }];
    console.log('ytm-rs: set braccatoLyrics.lyrics to instrumental track');
  }
  renderCustomLyrics(position);
}

// ---------------------------------------------------------------------------
// TTML parser (inline — no @braccato/parsers dependency)
// Handles formats: HH:MM:SS.mmm, MM:SS.mmm, SS.mmm
// ---------------------------------------------------------------------------
function parseTTMLTime(timeStr) {
  if (!timeStr) return 0;
  var s = String(timeStr).trim();
  if (!s.includes(':')) return parseFloat(s) || 0;
  var parts = s.split(':').map(function (p) { return parseFloat(p) || 0; });
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function parseTTML(ttml, songDur) {
  if (!ttml) return null;
  var lines = [];
  var INSTR_GAP = 5.0;

  var pRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  var match;
  while ((match = pRegex.exec(ttml)) !== null) {
    var tag = match[0];
    var inner = match[1];
    var bm = tag.match(/\bbegin="([^"]*)"/);
    var em = tag.match(/\bend="([^"]*)"/);
    var begin = bm ? parseTTMLTime(bm[1]) : 0;
    var end = em ? parseTTMLTime(em[1]) : begin;

    // Parse the <p> inner HTML with DOMParser so nested <span> elements inside
    // <span ttm:role="x-bg"> containers are handled correctly (regex can't count
    // nested open/close span tags reliably).
    var parser = new DOMParser();
    var doc = parser.parseFromString('<div>' + inner + '</div>', 'text/html');
    var root = doc.querySelector('div');

    var mainTexts = [];
    var mainParts = [];
    var bgParts = [];

    // Helper: check if a span IS an x-bg container
    function isXbgContainer(span) {
      return span.getAttribute('ttm:role') === 'x-bg' || span.getAttribute('role') === 'x-bg';
    }
    // Helper: check if a span is inside an x-bg container (via any ancestor)
    function isInsideXbg(span) {
      var ancestor = span.parentElement;
      while (ancestor && ancestor !== root) {
        if (ancestor.getAttribute('ttm:role') === 'x-bg' || ancestor.getAttribute('role') === 'x-bg') {
          return true;
        }
        ancestor = ancestor.parentElement;
      }
      return false;
    }

    // Iterate through root's child nodes in document order. Adjacent <span>
    // elements with no whitespace text node between them are syllables of the
    // same word and are grouped into one part. Whitespace text nodes mark
    // word boundaries.
    var childNodes = Array.from(root.childNodes);
    var currentWordSpans = [];

    function flushWordGroup() {
      if (currentWordSpans.length === 0) return;
      var words = currentWordSpans.map(function (s) { return s.text; }).join('');
      var startTime = currentWordSpans[0].startTimeMs;
      var endTime = currentWordSpans[currentWordSpans.length - 1].endTimeMs;
      mainParts.push({
        startTimeMs: startTime,
        durationMs: endTime - startTime,
        words: words
      });
      mainTexts.push(words);
      currentWordSpans = [];
    }

    childNodes.forEach(function (node) {
      if (node.nodeType === Node.TEXT_NODE) {
        // Any text between spans (typically whitespace) marks a word boundary
        flushWordGroup();
      }
      else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'SPAN') {
        var span = node;
        if (isXbgContainer(span)) {
          // x-bg container breaks word grouping; process its leaf spans as background
          flushWordGroup();
          var leafSpans = Array.from(span.querySelectorAll('span'));
          leafSpans.forEach(function (leaf) {
            var leafText = leaf.textContent.trim();
            if (!leafText) return;
            var lBegin = leaf.getAttribute('begin') ? parseTTMLTime(leaf.getAttribute('begin')) : begin;
            var lEnd = leaf.getAttribute('end') ? parseTTMLTime(leaf.getAttribute('end')) : end;
            bgParts.push({
              startTimeMs: Math.round(lBegin * 1000),
              durationMs: Math.round((lEnd - lBegin) * 1000),
              words: leafText,
              isBackground: true,
              backgroundGroup: 0
            });
          });
        }
        else if (!isInsideXbg(span)) {
          // Main (foreground) span — a syllable of the current word
          var text = span.textContent.trim();
          if (text) {
            var sBegin = span.getAttribute('begin') ? parseTTMLTime(span.getAttribute('begin')) : begin;
            var sEnd = span.getAttribute('end') ? parseTTMLTime(span.getAttribute('end')) : end;
            currentWordSpans.push({
              text: text,
              startTimeMs: Math.round(sBegin * 1000),
              endTimeMs: Math.round(sEnd * 1000)
            });
          }
        }
      }
    });
    flushWordGroup();

    // Line-timed TTMLs have no <span> children — the <p> text itself is the line.
    // If no main parts were collected, use the whole text as one line-level entry
    // WITHOUT parts, so Braccato renders it as line-synced (no word highlighting).
    if (mainParts.length === 0 && mainTexts.length === 0) {
      var fullText = root.textContent.trim();
      if (fullText) {
        mainTexts.push(fullText);
        // Do NOT push to mainParts — omitting parts keeps Braccato in line-synced mode.
      }
    }

    // Build main text with single spaces between words.
    var mainText = mainTexts.join(' ');

    // Only build rich-sync parts when we have span-based (word/syllable) timing.
    // Line-timed lyrics intentionally omit parts so Braccato stays in line-synced mode.
    var allParts = null;
    if (mainParts.length > 0) {
      var spacedMainParts = [];
      mainParts.forEach(function (part, index) {
        if (index > 0) {
          spacedMainParts.push({
            startTimeMs: part.startTimeMs,
            durationMs: 0,
            words: ' '
          });
        }
        spacedMainParts.push(part);
      });
      allParts = spacedMainParts.concat(bgParts).sort(function (a, b) {
        return a.startTimeMs - b.startTimeMs;
      });
    }

    if (mainText) {
      var lineObj = { begin: begin, end: end, text: mainText, type: 'lyric' };
      if (allParts) {
        lineObj.parts = allParts;
      }
      lines.push(lineObj);
    } else {
      lines.push({ begin: begin, end: end, text: '(Instrumental)', type: 'instrumental', parts: allParts });
    }
  }

  var gapRegex = /<gap\b[^>]*>/gi;
  while ((match = gapRegex.exec(ttml)) !== null) {
    var tag = match[0];
    var bm = tag.match(/\bbegin="([^"]*)"/);
    var em = tag.match(/\bend="([^"]*)"/);
    var begin = bm ? parseTTMLTime(bm[1]) : 0;
    var end = em ? parseTTMLTime(em[1]) : begin;
    lines.push({ begin: begin, end: end, text: '(Instrumental)', type: 'instrumental' });
  }

  lines.sort(function (a, b) { return a.begin - b.begin; });

  var detected = [];
  for (var i = 0; i < lines.length; i++) {
    detected.push(lines[i]);
    if (i < lines.length - 1) {
      var gap = lines[i + 1].begin - lines[i].end;
      if (gap > INSTR_GAP) {
        detected.push({
          begin: lines[i].end, end: lines[i + 1].begin,
          text: '(Instrumental)', type: 'instrumental'
        });
      }
    }
  }

  if (detected.length > 0 && detected[0].begin > INSTR_GAP) {
    detected.unshift({ begin: 0, end: detected[0].begin, text: '(Instrumental)', type: 'instrumental' });
  }

  if (detected.length > 0 && songDur && songDur > 0) {
    var lastEnd = detected[detected.length - 1].end;
    var tailGap = songDur - lastEnd;
    if (tailGap > INSTR_GAP) {
      detected.push({ begin: lastEnd, end: songDur, text: '(Instrumental)', type: 'instrumental' });
    }
  }

  return detected.length > 0 ? detected : null;
}

// ---------------------------------------------------------------------------
// LRC parser (inline)
// Handles [mm:ss.xx] format (2 or 3 digit fractional seconds)
// ---------------------------------------------------------------------------
function parseLRC(lrc, songDur) {
  if (!lrc) return null;
  var lines = [];
  var INSTR_GAP = 5.0;

  var regex = /\[(\d{1,2}):(\d{2})\.(\d{2,3})\](.*)/g;
  var match;
  while ((match = regex.exec(lrc)) !== null) {
    var minutes = parseFloat(match[1]) || 0;
    var seconds = parseFloat(match[2]) || 0;
    var frac = match[3];
    var ms = frac.length === 2 ? parseFloat(frac) * 10 : parseFloat(frac);
    var begin = minutes * 60 + seconds + ms / 1000;
    var text = match[4].trim();
    if (text) {
      lines.push({ begin: begin, end: begin, text: text, type: 'lyric' });
    } else {
      lines.push({ begin: begin, end: begin, text: '(Instrumental)', type: 'instrumental' });
    }
  }

  lines.sort(function (a, b) { return a.begin - b.begin; });

  for (var i = 0; i < lines.length; i++) {
    if (i < lines.length - 1) {
      lines[i].end = lines[i + 1].begin;
    } else if (songDur && songDur > 0) {
      lines[i].end = songDur;
    } else {
      lines[i].end = lines[i].begin + 5;
    }
  }

  var detected = [];
  for (var i = 0; i < lines.length; i++) {
    detected.push(lines[i]);
    if (i < lines.length - 1) {
      var gap = lines[i + 1].begin - lines[i].end;
      if (gap > INSTR_GAP) {
        detected.push({
          begin: lines[i].end, end: lines[i + 1].begin,
          text: '(Instrumental)', type: 'instrumental'
        });
      }
    }
  }

  if (detected.length > 0 && detected[0].begin > INSTR_GAP) {
    detected.unshift({ begin: 0, end: detected[0].begin, text: '(Instrumental)', type: 'instrumental' });
  }

  if (detected.length > 0 && songDur && songDur > 0) {
    var lastEnd = detected[detected.length - 1].end;
    var tailGap = songDur - lastEnd;
    if (tailGap > INSTR_GAP) {
      detected.push({ begin: lastEnd, end: songDur, text: '(Instrumental)', type: 'instrumental' });
    }
  }

  return detected.length > 0 ? detected : null;
}

// ---------------------------------------------------------------------------
// Render custom lyrics (fallback when Braccato not ready)
// ---------------------------------------------------------------------------
function renderCustomLyrics(posSec) {
  if (!$.lyricsDisplay || !$.lyricsPlaceholder) return;
  if (!isLyricsView) return;

  $.lyricsPlaceholder.style.display = 'none';
  $.lyricsDisplay.style.display = 'none';
  $.lyricsDisplay.innerHTML = '';

  if (!lyricsData || lyricsData.length === 0) {
    $.lyricsPlaceholder.style.display = '';
    return;
  }

  $.lyricsPlaceholder.style.display = 'none';
  $.lyricsDisplay.style.display = 'block';

  lyricsData.forEach(function (line, idx) {
    var lineDiv = document.createElement('div');
    lineDiv.className = 'lyrics-line ' + (line.type === 'instrumental' ? 'instrumental-line' : '');
    lineDiv.id = 'lyricLine' + idx;
    var mainDiv = document.createElement('div');
    mainDiv.className = 'lyrics-main';
    mainDiv.textContent = line.text;
    lineDiv.appendChild(mainDiv);
    if (line.parts && line.parts.length > 0) {
      line.parts.filter(function (p) { return p.isBackground === true; }).forEach(function (part) {
        var bgDiv = document.createElement('div');
        bgDiv.className = 'lyrics-background';
        bgDiv.textContent = part.words;
        lineDiv.appendChild(bgDiv);
      });
    }
    $.lyricsDisplay.appendChild(lineDiv);
  });

  updateLyricsHighlight(posSec);
}

function updateLyricsHighlight(posSec) {
  if (!lyricsData || !isLyricsView) return;
  var activeIdx = -1;
  for (var i = 0; i < lyricsData.length; i++) {
    var line = lyricsData[i];
    var next = lyricsData[i + 1];
    var lineEnd = next ? next.begin : posSec + 10;
    if (posSec >= line.begin && posSec < lineEnd) {
      activeIdx = i;
      break;
    }
  }
  lyricsData.forEach(function (line, idx) {
    var el = document.getElementById('lyricLine' + idx);
    if (el) {
      if (idx === activeIdx) {
        el.classList.add('active');
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        el.classList.remove('active');
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Render snapshot from WebSocket
// ---------------------------------------------------------------------------
function renderSnapshot(snap) {
  if (!snap) return;
  refs();

  var title = snap.title || '';
  var artist = snap.artist || '';
  var album = snap.album || '';
  var cover = snap.cover_url || null;
  var playing = !!snap.playing;

  isPlaying = playing;
  position = snap.position || 0;
  duration = snap.duration || 0;

  var songKey = title + '|' + artist;
  if (songKey && songKey !== currentSongKey) {
    console.log('ytm-rs: song changed, title:', title, 'artist:', artist);
    currentSongKey = songKey;
    if ($.braccatoLyrics) $.braccatoLyrics.lyrics = null;
    lyricsData = null;
    renderCustomLyrics(position);
    fetchLyrics(title, artist, album, duration);
  } else if (!title && !artist) {
    console.log('ytm-rs: snapshot has no song data');
  } else {
    console.log('ytm-rs: song unchanged:', title);
  }

  var hasArt = showAlbumArtProp && cover;
  function setArt(imgEl, noArtEl, url) {
    if (!hasArt) {
      if (imgEl) imgEl.style.display = 'none';
      if (noArtEl) noArtEl.style.display = '';
      return;
    }
    if (imgEl) {
      imgEl.onerror = function () {
        imgEl.style.display = 'none';
        if (noArtEl) noArtEl.style.display = '';
      };
      imgEl.onload = function () {
        imgEl.style.display = '';
        if (noArtEl) noArtEl.style.display = 'none';
      };
      imgEl.src = url;
      imgEl.style.display = '';
      if (noArtEl) noArtEl.style.display = 'none';
    }
  }
  setArt($.albumArt, $.noArt, cover);
  setArt($.albumArtL, $.noArtL, cover);

  if ($.title) $.title.textContent = title;
  if ($.titleL) $.titleL.textContent = title;

  if ($.tickerTitle) $.tickerTitle.textContent = title;
  updateTickerVisibility();

  if ($.artist) $.artist.textContent = artist;
  if ($.artistL) $.artistL.textContent = artist;
  if ($.album) $.album.textContent = album;
  if ($.albumL) $.albumL.textContent = album;

  updatePlayPauseButton(playing);
  updateProgressBar();

  if ($.braccatoLyrics && isLyricsView) {
    $.braccatoLyrics.currentTime = position;
    $.braccatoLyrics.playing = playing;
  }

  showState('content');
  showView(isLyricsView ? 'lyrics' : 'default');
}

function updatePlayPauseButton(playing) {
  var btns = [$.btnPlayPause, $.btnPlayPauseL];
  btns.forEach(function (btn) {
    if (!btn) return;
    var img = btn.querySelector('img');
    var svg = btn.querySelector('svg');
    if (playing) {
      btn.classList.add('playing');
      if (svg) svg.innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
    } else {
      btn.classList.remove('playing');
      if (svg) svg.innerHTML = '<path d="M8 5v14l11-7z"/></svg>';
    }
  });
}

// ---------------------------------------------------------------------------
// Show setup prompt (first install, websocket never connected)
// ---------------------------------------------------------------------------
function showSetupPrompt() {
  refs();
  showState('setup');
  if ($.stateTextSetup) $.stateTextSetup.textContent = 'Open ytm-rs and enable Stream Deck controls WebSocket';
  if ($.stateHint) $.stateHint.textContent = 'Settings > Connections > Stream Deck controls';
}

// ---------------------------------------------------------------------------
// Control handlers
// ---------------------------------------------------------------------------
function bindControls() {
  function onBtn(btnId, cmd, value) {
    var el = document.getElementById(btnId);
    if (!el) return;
    el.addEventListener('click', function () {
      sendCommand(cmd, value);
    });
  }

  onBtn('btnShuffle', 'shuffle');
  onBtn('btnPrev', 'prev');
  onBtn('btnPlayPause', 'toggle');
  onBtn('btnNext', 'next');
  onBtn('btnRepeat', 'repeat');
  onBtn('btnPrevL', 'prev');
  onBtn('btnPlayPauseL', 'toggle');
  onBtn('btnNextL', 'next');

  if ($.btnLyrics) $.btnLyrics.addEventListener('click', toggleLyrics);
  if ($.btnHideLyrics) $.btnHideLyrics.addEventListener('click', toggleLyrics);
}

function toggleLyrics() {
  if (!showLyricsProp) return;
  if (isLyricsView) {
    showView('default');
    if ($.btnLyrics) $.btnLyrics.classList.remove('lyrics-active');
    if ($.btnHideLyrics) $.btnHideLyrics.classList.remove('lyrics-active');
  } else {
    showView('lyrics');
    if ($.btnLyrics) $.btnLyrics.classList.add('lyrics-active');
    if ($.btnHideLyrics) $.btnHideLyrics.classList.add('lyrics-active');
    if (currentSnapshot && currentSnapshot.title && currentSnapshot.artist) {
      if (!lyricsData || lyricsData.length === 0) {
        fetchLyrics(currentSnapshot.title, currentSnapshot.artist, currentSnapshot.album || '', currentSnapshot.duration || 0);
      }
    }
    if ($.braccatoLyrics && currentSnapshot) {
      $.braccatoLyrics.currentTime = position;
      $.braccatoLyrics.playing = isPlaying;
    }
    renderCustomLyrics(position);
  }
}

// ---------------------------------------------------------------------------
// iCUE lifecycle
// ---------------------------------------------------------------------------
function onIcueInitialized() {
  refs();
  bindControls();
  applyStyles();
  showState('loading');
  // Load Braccato in background
  ensureBraccato().catch(function (e) {
    console.error('ytm-rs: Braccato load failed:', e);
  });
  connectWebSocket();
}

function onIcueDataUpdated() {
  applyStyles();
  var rr = getIcueProperty('refreshRate');
  if (rr !== undefined) refreshRateHz = clampRange(rr, 1, 5, 1);
  showLyricsProp = getIcueProperty('showLyrics') !== false;
  showAlbumArtProp = getIcueProperty('showAlbumArt') !== false;
  tickerEnabledProp = getIcueProperty('tickerEnabled') !== false;
  if (currentSnapshot) renderSnapshot(currentSnapshot);
}

function applyStyles() {
  var root = document.documentElement;
  var tc = getIcueProperty('textColor');
  var ac = getIcueProperty('accentColor');
  var bgc = getIcueProperty('backgroundColor');
  root.style.setProperty('--text-color', (typeof tc === 'string' && tc) ? tc : '#ffffff');
  root.style.setProperty('--accent-color', (typeof ac === 'string' && ac) ? ac : '#4a90e2');
  root.style.setProperty('--bg-color', (typeof bgc === 'string' && bgc) ? bgc : '#000000');
}

// ---------------------------------------------------------------------------
// Boot check with retry (iCUE_initialized is a race, not a fact)
// ---------------------------------------------------------------------------
var bootAttempts = 0, BOOT_RETRY_MS = 100, BOOT_RETRY_MAX = 15;
function bootCheck() {
  if (typeof iCUE_initialized !== 'undefined' && iCUE_initialized) {
    onIcueInitialized();
    return;
  }
  if (bootAttempts < BOOT_RETRY_MAX) {
    bootAttempts++;
    setTimeout(bootCheck, BOOT_RETRY_MS);
    return;
  }
  onIcueInitialized();
}
bootCheck();

// ---------------------------------------------------------------------------
// Expose for testing / debug
// ---------------------------------------------------------------------------
window.ytmRsWidget = {
  sendCommand: sendCommand,
  connectWebSocket: connectWebSocket,
  renderSnapshot: renderSnapshot,
  toggleLyrics: toggleLyrics,
  ensureBraccato: ensureBraccato
};
