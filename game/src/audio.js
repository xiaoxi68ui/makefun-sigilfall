/* SIGILFALL audio: procedural WebAudio only. No assets, no network.
   globalThis.SigilfallAudio = { init, play, startMusic, stopMusic,
   setDanger, toggleMute, isMuted } */
(function () {
  'use strict';

  var ctx = null;
  var master = null;
  var musicGain = null;
  var sfxGain = null;
  var muted = false;
  var musicOn = false;
  var dangerOn = false;
  var scheduler = null;
  var nextBeatTime = 0;
  var beat = 0;
  var heartTimer = null;

  try {
    muted = globalThis.localStorage &&
      globalThis.localStorage.getItem('sigilfall.muted') === '1';
  } catch (e) { muted = false; }

  function init() {
    if (ctx) {
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      return true;
    }
    var AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    try {
      ctx = new AC();
    } catch (e) { return false; }
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 6;
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.9;
    master.connect(comp);
    musicGain = ctx.createGain();
    musicGain.gain.value = 0.34;
    musicGain.connect(master);
    sfxGain = ctx.createGain();
    sfxGain.gain.value = 0.9;
    sfxGain.connect(master);
    if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
    return true;
  }

  function now() { return ctx ? ctx.currentTime : 0; }

  function env(gainNode, t, attack, peak, decay) {
    var g = gainNode.gain;
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  function tone(freq, t, dur, type, peak, dest, slideTo) {
    if (!ctx) return;
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    env(g, t, 0.008, peak, dur);
    o.connect(g);
    g.connect(dest || sfxGain);
    o.start(t);
    o.stop(t + dur + 0.1);
  }

  function noise(t, dur, peak, filterFreq, type) {
    if (!ctx) return;
    var len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var src = ctx.createBufferSource();
    src.buffer = buf;
    var f = ctx.createBiquadFilter();
    f.type = type || 'lowpass';
    f.frequency.value = filterFreq || 900;
    var g = ctx.createGain();
    env(g, t, 0.004, peak, dur);
    src.connect(f); f.connect(g); g.connect(sfxGain);
    src.start(t);
  }

  /* A bell: inharmonic partials with long decay. */
  function bell(baseFreq, t, peak, dur) {
    if (!ctx) return;
    var partials = [1, 2.02, 2.74, 3.76, 5.4];
    var gains = [1, 0.55, 0.38, 0.2, 0.1];
    for (var i = 0; i < partials.length; i++) {
      tone(baseFreq * partials[i], t, dur * (1 - i * 0.13), 'sine',
        peak * gains[i], sfxGain);
    }
    noise(t, 0.05, peak * 0.25, 3200, 'highpass');
  }

  function pluck(freq, t, peak, dest) {
    tone(freq, t, 0.55, 'triangle', peak, dest || sfxGain);
    tone(freq * 2, t, 0.22, 'sine', peak * 0.35, dest || sfxGain);
  }

  var PENTA = [220, 261.63, 293.66, 329.63, 392, 440, 523.25, 587.33, 659.25];
  var CHORDS = [
    [110, 164.81, 261.63],   /* Am */
    [87.31, 130.81, 174.61], /* F  */
    [98, 146.83, 196],       /* G  */
    [110, 164.81, 220]       /* Am */
  ];

  function padChord(freqs, t, dur) {
    if (!ctx) return;
    var f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(420, t);
    f.frequency.linearRampToValueAtTime(760, t + dur * 0.5);
    f.frequency.linearRampToValueAtTime(420, t + dur);
    f.connect(musicGain);
    for (var i = 0; i < freqs.length; i++) {
      for (var d = -1; d <= 1; d += 2) {
        var o = ctx.createOscillator();
        var g = ctx.createGain();
        o.type = 'sawtooth';
        o.frequency.value = freqs[i];
        o.detune.value = d * 6;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.028, t + dur * 0.3);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(f);
        o.start(t); o.stop(t + dur + 0.1);
      }
    }
  }

  function scheduleBeat() {
    if (!ctx || !musicOn) return;
    var beatDur = 1.15; /* slow tolling tempo */
    while (nextBeatTime < ctx.currentTime + 2.4) {
      var t = Math.max(nextBeatTime, ctx.currentTime + 0.03);
      if (beat % 4 === 0) {
        padChord(CHORDS[(beat / 4) % CHORDS.length | 0], t, beatDur * 4.2);
        bell(110, t, 0.05, 3.2); /* distant toll under the pad */
      }
      if (beat % 2 === 1 && Math.random() < 0.8) {
        pluck(PENTA[(Math.random() * PENTA.length) | 0], t, 0.05, musicGain);
      }
      if (dangerOn && beat % 2 === 0) {
        tone(55, t, 1.6, 'sine', 0.09, musicGain); /* low drone */
      }
      nextBeatTime += beatDur;
      beat++;
    }
  }

  function startMusic() {
    if (!init()) return;
    if (musicOn) return;
    musicOn = true;
    beat = 0;
    nextBeatTime = ctx.currentTime + 0.06;
    scheduleBeat();
    scheduler = setInterval(scheduleBeat, 500);
  }

  function stopMusic() {
    musicOn = false;
    if (scheduler) { clearInterval(scheduler); scheduler = null; }
  }

  function heartbeat() {
    if (!ctx || !dangerOn) return;
    var t = now();
    tone(58, t, 0.16, 'sine', 0.5, sfxGain, 42);
    tone(52, t + 0.22, 0.14, 'sine', 0.34, sfxGain, 40);
  }

  function setDanger(on) {
    dangerOn = !!on;
    if (dangerOn && ctx && !heartTimer) {
      heartbeat();
      heartTimer = setInterval(heartbeat, 1150);
    } else if (!dangerOn && heartTimer) {
      clearInterval(heartTimer);
      heartTimer = null;
    }
  }

  function play(name, opts) {
    if (!ctx) return;
    opts = opts || {};
    var t = now() + 0.01;
    var i, n;
    switch (name) {
      case 'ui': pluck(660, t, 0.08); break;
      case 'select': pluck(523.25, t, 0.1); pluck(783.99, t + 0.06, 0.07); break;
      case 'cancel': pluck(392, t, 0.08); pluck(311, t + 0.06, 0.06); break;
      case 'move': noise(t, 0.12, 0.06, 500); tone(140, t, 0.1, 'sine', 0.05, sfxGain, 95); break;
      case 'step': noise(t, 0.07, 0.045, 650); break;
      case 'hit':
        noise(t, 0.16, 0.32, 1400);
        tone(150, t, 0.2, 'square', 0.12, sfxGain, 60);
        break;
      case 'heavyHit':
        noise(t, 0.3, 0.45, 800);
        tone(95, t, 0.4, 'square', 0.2, sfxGain, 38);
        bell(196, t, 0.08, 1.2);
        break;
      case 'block': tone(880, t, 0.18, 'triangle', 0.12, sfxGain, 660); noise(t, 0.08, 0.1, 2600, 'highpass'); break;
      case 'sigil':
        bell(659.25, t, 0.14, 1.4);
        pluck(1318.5, t + 0.03, 0.08);
        break;
      case 'chain':
        n = Math.min(8, Math.max(2, opts.count || 3));
        for (i = 0; i < n; i++) {
          bell(PENTA[Math.min(PENTA.length - 1, 3 + i)] * 2, t + i * 0.09, 0.13, 1.3);
        }
        break;
      case 'paint': pluck(987.77, t, 0.07); tone(493.88, t, 0.3, 'sine', 0.05, sfxGain); break;
      case 'heal': pluck(523.25, t, 0.09); pluck(659.25, t + 0.09, 0.09); pluck(783.99, t + 0.18, 0.09); break;
      case 'death':
        tone(220, t, 0.55, 'sawtooth', 0.1, sfxGain, 55);
        noise(t, 0.4, 0.18, 500);
        break;
      case 'push': noise(t, 0.2, 0.16, 700); tone(120, t, 0.22, 'sine', 0.1, sfxGain, 70); break;
      case 'endturn': bell(164.81, t, 0.16, 2.2); break;
      case 'newround': bell(329.63, t, 0.12, 1.8); pluck(659.25, t + 0.12, 0.07); break;
      case 'toll': bell(98, t, 0.5, 4.5); bell(147, t + 0.02, 0.22, 3.6); break;
      case 'spawn': tone(180, t, 0.4, 'sawtooth', 0.06, sfxGain, 420); break;
      case 'reward': pluck(659.25, t, 0.1); pluck(783.99, t + 0.1, 0.1); pluck(1046.5, t + 0.2, 0.12); break;
      case 'victory':
        bell(261.63, t, 0.3, 4);
        [523.25, 659.25, 783.99, 1046.5].forEach(function (f, k) {
          pluck(f, t + 0.15 + k * 0.16, 0.14);
        });
        bell(392, t + 0.85, 0.2, 3.4);
        break;
      case 'defeat':
        bell(130.81, t, 0.34, 4.5);
        tone(196, t + 0.3, 1.6, 'triangle', 0.1, sfxGain, 98);
        tone(146.83, t + 0.9, 2, 'triangle', 0.09, sfxGain, 73.4);
        break;
      case 'error': tone(185, t, 0.16, 'square', 0.06, sfxGain, 155); break;
      default: pluck(440, t, 0.06); break;
    }
  }

  function toggleMute() {
    muted = !muted;
    try {
      if (globalThis.localStorage) {
        globalThis.localStorage.setItem('sigilfall.muted', muted ? '1' : '0');
      }
    } catch (e) { /* storage unavailable */ }
    if (master && ctx) {
      master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, 0.03);
    }
    return muted;
  }

  globalThis.SigilfallAudio = {
    init: init,
    play: play,
    startMusic: startMusic,
    stopMusic: stopMusic,
    setDanger: setDanger,
    toggleMute: toggleMute,
    isMuted: function () { return muted; }
  };
})();
