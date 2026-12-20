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
    console.log('ytm-rs: loading Braccato element and parsers...');
    await import("../braccato/core/dist/element.js");
    await customElements.whenDefined('braccato-lyrics');
    const parsers = await import("../braccato/parsers/dist/index.js");
    window.TTMLParser = parsers.TTMLParser;
    window.LRCParser = parsers.LRCParser;
    braccatoReady = true;
    console.log('ytm-rs: Braccato element and parsers loaded successfully');
    // Re-apply any lyrics that were fetched before Braccato was ready
    if (lyricsData && lyricsData.length > 0 && $.braccatoLyrics) {
      $.braccatoLyrics.lyrics = lyricsData;
      console.log('ytm-rs: re-applied', lyricsData.length, 'lyric lines to Braccato');
    }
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
      if (lyricsData && lyricsData.length > 0) {
        $.braccatoLyrics.lyrics = lyricsData;
      }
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
    var parsed = TTMLParser ? TTMLParser.parse(ttml, Math.floor(dur || 0) * 1000) : [];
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
    var parsed = LRCParser ? LRCParser.parse(best.syncedLyrics, Math.floor(dur || 0) * 1000) : [];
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
    if ($.braccatoLyrics) {
      $.braccatoLyrics.lyrics = parsed;
      console.log('ytm-rs: set braccatoLyrics.lyrics with', parsed.length, 'lines');
    }
  } else {
    lyricsData = null;
    if ($.braccatoLyrics) {
      $.braccatoLyrics.lyrics = null;
    }
  }
}

function setInstrumentalData(dur) {
  var durSec = dur || 0;
  if (durSec <= 0) durSec = 300; // fallback 5 minutes
  console.log('ytm-rs: setting instrumental track for', durSec, 'seconds');
  lyricsData = [{
    startTimeMs: 0,
    durationMs: durSec * 1000,
    words: '(Instrumental)',
    isInstrumental: true
  }];
  if ($.braccatoLyrics) {
    $.braccatoLyrics.lyrics = lyricsData;
    console.log('ytm-rs: set braccatoLyrics.lyrics to instrumental track');
  }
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
