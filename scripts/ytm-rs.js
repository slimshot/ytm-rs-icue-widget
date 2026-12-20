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
// ytm-rs reports position in whole seconds. Braccato treats a clock step over 0.5s as a seek,
// so ignore server updates inside this window and interpolate locally instead.
const LYRICS_SEEK_TOLERANCE_S = 2;
const LYRICS_CLOCK_MS = 100;

// ---------------------------------------------------------------------------
// Braccato dynamic import state
// Parsers import "fast-xml-parser", resolved by the import map to node_modules.
// ---------------------------------------------------------------------------
let braccatoReady = false;
let braccatoLoadPromise = null;

function ensureBraccato() {
  if (braccatoReady && window.TTMLParser && window.LRCParser) return Promise.resolve(true);
  if (braccatoLoadPromise) return braccatoLoadPromise;
  braccatoLoadPromise = (async function () {
    console.log('ytm-rs: loading Braccato element and parsers...');
    await import("../braccato/core/dist/element.js");
    await customElements.whenDefined('braccato-lyrics');
    const parsers = await import("../braccato/parsers/dist/index.js");
    if (!parsers.TTMLParser || !parsers.LRCParser) {
      throw new Error('Braccato parsers did not export TTMLParser and LRCParser');
    }
    window.TTMLParser = parsers.TTMLParser;
    window.LRCParser = parsers.LRCParser;
    braccatoReady = true;
    console.log('ytm-rs: Braccato element and parsers loaded successfully');
    if (lyricsData && lyricsData.length > 0) {
      publishLyrics(lyricsData);
      console.log('ytm-rs: re-applied', lyricsData.length, 'lyric lines to Braccato');
    }
    return true;
  })().catch(function (e) {
    braccatoLoadPromise = null;
    braccatoReady = false;
    console.error('ytm-rs: Braccato load failed:', e);
    throw e;
  });
  return braccatoLoadPromise;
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
let positionAnchorS = 0;
let positionAnchorAt = 0;
let positionAnchored = false;
let duration = 0;
let refreshRateHz = 1;
let showLyricsProp = true;
let showAlbumArtProp = true;
let tickerEnabledProp = true;
let lyricsData = null; // Braccato lyric lines
let appliedLyrics = null;
let lyricsFetchingFor = null; // song key currently being fetched, to prevent duplicate calls
let lyricsRetryTimer = null;
let lyricsRetryCount = 0;
let tickerDefault = null;
let tickerLyrics = null;
let mediaBackground = null;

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
      if (lyricsData && lyricsData.length > 0) publishLyrics(lyricsData);
    }
  }
}

function ensureTickers() {
  if (!window.TickerTracker || typeof TickerTracker.create !== 'function') return;
  if (!tickerDefault) tickerDefault = TickerTracker.create('tickerTitle', 'tickerTrack', 'tickerText');
  if (!tickerLyrics) tickerLyrics = TickerTracker.create('tickerTitleL', 'tickerTrackL', 'tickerTextL');
}

function updateTickerVisibility() {
  var title = currentSnapshot && currentSnapshot.title;
  var showDefaultTicker = !isLyricsView && tickerEnabledProp && !!title;
  var showLyricsTicker = isLyricsView && tickerEnabledProp && !!title;

  if ($.title) $.title.style.display = showDefaultTicker ? 'none' : '';
  if ($.tickerTitle) $.tickerTitle.style.display = showDefaultTicker ? '' : 'none';
  if ($.titleL) $.titleL.style.display = showLyricsTicker ? 'none' : '';
  if ($.tickerTitleL) $.tickerTitleL.style.display = showLyricsTicker ? '' : 'none';

  if ($.mainContent) {
    $.mainContent.classList.toggle('ticker-visible', showDefaultTicker || showLyricsTicker);
    $.mainContent.classList.toggle('ticker-hidden', !(showDefaultTicker || showLyricsTicker));
  }

  if (!showDefaultTicker && !showLyricsTicker) return;
  ensureTickers();
  var active = showLyricsTicker ? tickerLyrics : tickerDefault;
  if (!active) return;
  active.setText(title);
  active.recalculate();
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
// Playback clock
// The socket position is whole seconds. A local clock fills in the milliseconds.
// A server sample is applied only when it disagrees by more than LYRICS_SEEK_TOLERANCE_S,
// or on song change / play-state change. Otherwise each sample seeks the lyrics backward.
// ---------------------------------------------------------------------------
function clockNow() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function readLocalPosition() {
  if (!positionAnchored) return position;
  if (!isPlaying) return positionAnchorS;
  var elapsed = Math.max(0, (clockNow() - positionAnchorAt) / 1000);
  var next = positionAnchorS + elapsed;
  if (duration > 0 && next > duration) next = duration;
  return next;
}

function anchorPosition(serverS) {
  positionAnchorS = serverS;
  positionAnchorAt = clockNow();
  position = serverS;
  positionAnchored = true;
}

function acceptServerPosition(serverS, force) {
  if (!positionAnchored || force || !isPlaying) {
    anchorPosition(serverS);
    return true;
  }
  if (Math.abs(serverS - readLocalPosition()) > LYRICS_SEEK_TOLERANCE_S) {
    anchorPosition(serverS);
    return true;
  }
  return false;
}

function pushLyricsClock() {
  if (!$.braccatoLyrics || !isLyricsView || !braccatoReady) return;
  $.braccatoLyrics.currentTime = position;
  $.braccatoLyrics.playing = isPlaying;
}

function schedulePositionTick() {
  clearInterval(lyricsTimer);
  lyricsTimer = setInterval(function () {
    if (!isPlaying) return;
    position = readLocalPosition();
    updateProgressBar();
    pushLyricsClock();
  }, LYRICS_CLOCK_MS);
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
    try {
      await ensureBraccato();
    } catch (e) {
      if (fetchKey !== currentSongKey) return;
      scheduleLyricsRetry(song, artist, album, dur, fetchKey);
      return;
    }
    if (fetchKey !== currentSongKey) return;
    if (!window.TTMLParser || !window.LRCParser) {
      scheduleLyricsRetry(song, artist, album, dur, fetchKey);
      return;
    }
    lyricsRetryCount = 0;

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
    var parsed = window.TTMLParser.parse(ttml, Math.floor(dur || 0) * 1000);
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
    var parsed = window.LRCParser.parse(best.syncedLyrics, Math.floor(dur || 0) * 1000);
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

function scheduleLyricsRetry(song, artist, album, dur, fetchKey) {
  if (lyricsRetryTimer) return;
  if (lyricsRetryCount >= 3) {
    console.warn('ytm-rs: parsers still unavailable, leaving lyrics empty');
    setLyricsData(null);
    return;
  }
  lyricsRetryCount += 1;
  var delay = 1500 * lyricsRetryCount;
  console.warn('ytm-rs: parsers not ready, retrying lyrics in', delay, 'ms');
  lyricsRetryTimer = setTimeout(function () {
    lyricsRetryTimer = null;
    if (fetchKey !== currentSongKey) return;
    fetchLyrics(song, artist, album, dur);
  }, delay);
}

function publishLyrics(next) {
  if (!$.braccatoLyrics) refs();
  if (!$.braccatoLyrics) return;
  if (appliedLyrics === next) return;
  if (next && currentSongKey) {
    $.braccatoLyrics.lyricsOptions = { songKey: currentSongKey };
  }
  $.braccatoLyrics.lyrics = next;
  appliedLyrics = next;
}

function setLyricsData(parsed) {
  console.log('ytm-rs: setLyricsData called, parsed:', parsed ? parsed.length : 0, 'lines');
  if (parsed && parsed.length > 0) {
    lyricsData = parsed;
    publishLyrics(parsed);
    console.log('ytm-rs: set braccatoLyrics.lyrics with', parsed.length, 'lines');
  } else {
    lyricsData = null;
    publishLyrics(null);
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
  publishLyrics(lyricsData);
  console.log('ytm-rs: set braccatoLyrics.lyrics to instrumental track');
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
  var wasPlaying = isPlaying;
  var serverPos = Number(snap.position);
  if (!Number.isFinite(serverPos) || serverPos < 0) serverPos = 0;

  isPlaying = playing;
  duration = snap.duration || 0;

  var songKey = title + '|' + artist;
  var songChanged = !!(songKey && songKey !== currentSongKey);
  if (songChanged) {
    positionAnchored = false;
    console.log('ytm-rs: song changed, title:', title, 'artist:', artist);
    currentSongKey = songKey;
    lyricsRetryCount = 0;
    if (lyricsRetryTimer) {
      clearTimeout(lyricsRetryTimer);
      lyricsRetryTimer = null;
    }
    lyricsData = null;
    publishLyrics(null);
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
  updateTickerVisibility();

  if ($.artist) $.artist.textContent = artist;
  if ($.artistL) $.artistL.textContent = artist;
  if ($.album) $.album.textContent = album;
  if ($.albumL) $.albumL.textContent = album;

  var snapped = acceptServerPosition(serverPos, songChanged || wasPlaying !== isPlaying);
  position = readLocalPosition();

  updatePlayPauseButton(playing);
  updateProgressBar();

  if (snapped || !isPlaying) pushLyricsClock();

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
      if (svg) svg.innerHTML = '<path d="M8 5v14l11-7z"/>';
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

function resolveMediaPath(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value.pathToAsset) return value.pathToAsset;
  if (value.path) return value.path;
  if (value.value) return value.value;
  return '';
}

function normalizeMediaConfig(rawMedia) {
  var mediaPath = resolveMediaPath(rawMedia);
  if (!mediaPath) return null;
  var base = (rawMedia && typeof rawMedia === 'object') ? rawMedia : {};
  return {
    path: base.pathToAsset || mediaPath,
    baseWidth: Number(base.baseWidth) || Number(base.baseSizeX) || 0,
    baseHeight: Number(base.baseHeight) || Number(base.baseSizeY) || 0,
    scale: Number.isFinite(Number(base.scale)) ? Number(base.scale) : 1,
    positionX: Number(base.positionX) || 0,
    positionY: Number(base.positionY) || 0,
    angle: Number(base.angle) || 0
  };
}

function createMediaBackgroundComponent(container) {
  if (!container) return { clear: function () {}, loadMedia: function () {} };
  if (typeof MediaViewer === 'function') {
    var viewer = new MediaViewer({
      container: container,
      onMediaLoaded: function () {},
      onMediaError: function (e) { console.error('ytm-rs: media background error:', e); }
    });
    return {
      clear: function () { viewer.clear(); },
      loadMedia: function (config) { viewer.loadMedia(config); }
    };
  }
  return {
    clear: function () {
      container.style.backgroundImage = '';
      container.style.visibility = 'hidden';
    },
    loadMedia: function (config) {
      var p = config && config.path ? config.path : resolveMediaPath(config);
      if (!p) {
        container.style.backgroundImage = '';
        container.style.visibility = 'hidden';
        return;
      }
      container.style.backgroundImage = "url('" + String(p).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "')";
      container.style.backgroundRepeat = 'no-repeat';
      container.style.backgroundSize = 'cover';
      container.style.backgroundPosition = 'center';
      container.style.visibility = 'visible';
    }
  };
}

function ensureMediaBackground() {
  if (mediaBackground) return mediaBackground;
  mediaBackground = createMediaBackgroundComponent(document.getElementById('media-background'));
  return mediaBackground;
}

function applyStyles() {
  var root = document.documentElement;
  var tc = getIcueProperty('textColor');
  var ac = getIcueProperty('accentColor');
  var bgc = getIcueProperty('backgroundColor');
  root.style.setProperty('--text-color', (typeof tc === 'string' && tc) ? tc : '#ffffff');
  root.style.setProperty('--accent-color', (typeof ac === 'string' && ac) ? ac : '#4a90e2');
  root.style.setProperty('--bg-color', (typeof bgc === 'string' && bgc) ? bgc : '#000000');
  root.style.setProperty('--bg-blur', clampRange(getIcueProperty('glassBlur'), 0, 30, 0) + 'px');
  root.style.setProperty('--bg-opacity', String(clampRange(getIcueProperty('transparency'), 0, 100, 100) / 100));

  var viewer = ensureMediaBackground();
  var mediaConfig = normalizeMediaConfig(getIcueProperty('backgroundMedia'));
  if (!mediaConfig) viewer.clear();
  else viewer.loadMedia(mediaConfig);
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
