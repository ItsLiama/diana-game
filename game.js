'use strict';
// ============================================================================
//  הצל את דיאנה!  —  a tiny canvas game, plain JS, no build step.
// ============================================================================

// Edit this to change the message shown on the win screen.
const FINAL_MESSAGE = 'אני אוהב אותך הכי הרבה בעולם ❤️';

const W = 960, H = 540;          // logical size
const GROUND = 478;              // y of the ground line
const FONT = '"Varela Round", "Arial Rounded MT Bold", "Rubik", "Heebo", "Segoe UI", Arial, sans-serif';

const ROOSTER_HP = 20;            // each punch = 1 HP
const TIRED_TIME = 6;             // seconds the rooster stays tired (no punch limit)
const PUNCH_TIME = 0.25;          // punch animation length = punch cooldown
const TYPE_CPS = 30;              // typewriter speed (chars / second)
const ROUND_MIN = 8, ROUND_MAX = 10;   // dodge round length (random)
const MAX_HEARTS = 3;

// player physics (height above ground, positive = up)
const JUMP_V = 900, GRAVITY = 3400, JUMP_BUFFER = 0.15;

// target on-screen sizes (logical px)
const PLAYER_H = 150, ROOSTER_H = 260, CAGE_H = 190, GIRL_H = 140, TAXI_H = 230;

const PLAYER_X = 200, ROOSTER_X = 800, CAGE_X = 780;
const CAGE_PIVOT_Y = -40, CAGE_TOP = 16;   // chain hangs from above the screen

const LOW_LANE = GROUND - 34, HIGH_LANE = GROUND - 168, DRUM_R = 14;

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const rotateBanner = document.getElementById('rotate');

// ============================================================================
//  Sprite sheet slicing (runs once at load)
// ============================================================================

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('לא ניתן לטעון את ' + src));
    img.src = src;
  });
}

/**
 * Split a sheet into frames.
 *  1. Label connected components of opaque pixels (alpha > threshold).
 *     Tiny specks (compression noise) are dropped.
 *  2. Optionally pull out a "projectile": the biggest detached piece that sits
 *     in the empty space between two frames (the drumstick in the rooster sheet).
 *  3. Group pieces into frames: first try fully transparent column gaps; if that
 *     doesn't give the expected number of frames (sheets where effects overlap a
 *     neighbour's columns), use the N largest pieces as frame bodies and attach
 *     every other piece (stars, sweat, puffs) to the nearest body.
 *  4. Grow each frame by a few px into soft (semi-transparent) edge pixels, then
 *     copy only that frame's pixels into its own trimmed canvas.
 * Each frame records its body's bottom and center so frames align on the feet.
 */
function sliceSheet(img, opts) {
  const expected = opts.expected;
  const th = opts.alphaThreshold ?? 64;
  const w = img.naturalWidth, h = img.naturalHeight, N = w * h;
  const src = makeCanvas(w, h);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const data = sctx.getImageData(0, 0, w, h).data;   // throws on file:// (tainted)

  // optional: wipe areas (in sheet px) before slicing, e.g. a heart that touches a face
  for (const [ex0, ey0, ex1, ey1] of opts.erase || []) {
    for (let y = Math.max(0, ey0); y < Math.min(h, ey1); y++)
      for (let x = Math.max(0, ex0); x < Math.min(w, ex1); x++) data[(y * w + x) * 4 + 3] = 0;
  }
  const alpha = new Uint8Array(N);
  for (let i = 0; i < N; i++) alpha[i] = data[i * 4 + 3];

  // --- 1. connected components (8-neighbour flood fill) ---
  const labels = new Int32Array(N);
  const stack = new Int32Array(N);
  const comps = [null];
  for (let i = 0; i < N; i++) {
    if (labels[i] || alpha[i] <= th) continue;
    const id = comps.length;
    let sp = 0, area = 0, minX = w, minY = h, maxX = 0, maxY = 0;
    stack[sp++] = i; labels[i] = id;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy; if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx; if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (!labels[q] && alpha[q] > th) { labels[q] = id; stack[sp++] = q; }
        }
      }
    }
    comps.push({ id, area, minX, minY, maxX: maxX + 1, maxY: maxY + 1,
                 cx: (minX + maxX + 1) / 2, cy: (minY + maxY + 1) / 2, group: -1 });
  }
  const minArea = opts.minArea ?? 40;
  const pieces = comps.slice(1).filter(c => c.area >= minArea);
  const maxArea = Math.max(...pieces.map(c => c.area));

  const byArea = [...pieces].sort((a, b) => b.area - a.area);
  const bodies = byArea.slice(0, expected).sort((a, b) => a.cx - b.cx);

  // --- 2. projectile ---
  let projectile = null;
  if (opts.extractProjectile) {
    const insideBody = c => bodies.some(b => c.cx >= b.minX && c.cx <= b.maxX);
    const cands = pieces.filter(c => !bodies.includes(c) && c.area > maxArea * 0.02 && !insideBody(c))
                        .sort((a, b) => b.area - a.area);
    if (cands.length) { projectile = cands[0]; projectile.group = expected; }
  }
  const rest = pieces.filter(c => c !== projectile);

  // --- 3. group pieces into frames ---
  const cols = new Uint8Array(w);
  for (const c of rest) for (let x = c.minX; x < c.maxX; x++) cols[x] = 1;
  const runs = [];
  for (let x = 0, s = -1; x <= w; x++) {
    const on = x < w && cols[x];
    if (on && s < 0) s = x;
    if (!on && s >= 0) { runs.push([s, x]); s = -1; }
  }
  let method;
  if (runs.length === expected) {
    method = 'column gaps';
    for (const c of rest) c.group = runs.findIndex(r => c.cx >= r[0] && c.cx < r[1]);
  } else {
    method = 'nearest body';
    bodies.forEach((b, i) => b.group = i);
    const gap = (a, b) => {
      const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
      const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
      return Math.hypot(dx, dy);
    };
    for (const c of rest) {
      if (c.group >= 0) continue;
      let best = 0, bd = Infinity;
      bodies.forEach((b, i) => { const d = gap(c, b); if (d < bd) { bd = d; best = i; } });
      c.group = best;
    }
  }

  // optional: keep only each frame's body, drop detached effects (hearts, lines)
  if (opts.bodyOnly) {
    for (let g = 0; g < expected; g++) {
      const list = rest.filter(c => c.group === g);
      const body = list.reduce((a, b) => (b.area > a.area ? b : a), list[0]);
      for (const c of list) if (c !== body) c.group = -1;
    }
  }

  // --- 4. per-pixel group map, grown into soft edges ---
  const groupOf = new Int16Array(comps.length).fill(-1);
  for (const c of pieces) groupOf[c.id] = c.group;
  let pg = new Int16Array(N).fill(-1);
  for (let i = 0; i < N; i++) if (labels[i]) pg[i] = groupOf[labels[i]];
  for (let pass = 0; pass < 3; pass++) {
    const next = pg.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (pg[i] >= 0 || labels[i] || alpha[i] === 0) continue;
        let g = -1;
        if (x > 0 && pg[i - 1] >= 0) g = pg[i - 1];
        else if (x < w - 1 && pg[i + 1] >= 0) g = pg[i + 1];
        else if (y > 0 && pg[i - w] >= 0) g = pg[i - w];
        else if (y < h - 1 && pg[i + w] >= 0) g = pg[i + w];
        if (g >= 0) next[i] = g;
      }
    }
    pg = next;
  }

  const extract = (g, list, body) => {
    const PAD = 4;
    const x0 = Math.max(0, Math.min(...list.map(c => c.minX)) - PAD);
    const y0 = Math.max(0, Math.min(...list.map(c => c.minY)) - PAD);
    const x1 = Math.min(w, Math.max(...list.map(c => c.maxX)) + PAD);
    const y1 = Math.min(h, Math.max(...list.map(c => c.maxY)) + PAD);
    const fw = x1 - x0, fh = y1 - y0;
    const c = makeCanvas(fw, fh);
    const cctx = c.getContext('2d');
    const out = cctx.createImageData(fw, fh);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        if (pg[i] !== g) continue;
        const o = ((y - y0) * fw + (x - x0)) * 4, s4 = i * 4;
        out.data[o] = data[s4]; out.data[o + 1] = data[s4 + 1];
        out.data[o + 2] = data[s4 + 2]; out.data[o + 3] = data[s4 + 3];
      }
    }
    cctx.putImageData(out, 0, 0);
    return {
      canvas: c, w: fw, h: fh,
      ax: body.cx - x0,            // body center x inside the frame
      ay: body.maxY - y0,          // body bottom (feet) inside the frame
      bodyH: body.maxY - body.minY,
      bodyL: body.minX - x0, bodyR: body.maxX - x0,
      sheetX: x0, sheetY: y0, sheetCx: body.cx, sheetBottom: body.maxY, sheetCy: body.cy,
    };
  };

  const frames = [];
  for (let g = 0; g < expected; g++) {
    const list = rest.filter(c => c.group === g);
    if (!list.length) throw new Error('slicing failed: frame ' + g + ' is empty');
    const body = list.reduce((a, b) => (b.area > a.area ? b : a));
    frames.push(extract(g, list, body));
  }
  const proj = projectile ? extract(expected, [projectile], projectile) : null;
  if (proj) { proj.ax = proj.w / 2; proj.ay = proj.h / 2; }
  console.log(`[slice] ${opts.name}: ${frames.length} frames via ${method}` +
              (proj ? ' + projectile' : ''), frames.map(f => `${f.w}x${f.h}`).join(' '));
  return { frames, projectile: proj };
}

// High-quality downscale (repeated halving) so big sprites stay smooth when drawn small.
function downscale(frame, factor) {
  if (factor >= 1) return frame;
  let cur = frame.canvas;
  const tw = Math.max(1, Math.round(frame.w * factor)), th = Math.max(1, Math.round(frame.h * factor));
  while (cur.width / 2 >= tw * 1.0001 && cur.height / 2 >= th) {
    const n = makeCanvas(cur.width / 2, cur.height / 2);
    const nctx = n.getContext('2d');
    nctx.imageSmoothingEnabled = true; nctx.imageSmoothingQuality = 'high';
    nctx.drawImage(cur, 0, 0, n.width, n.height);
    cur = n;
  }
  const out = makeCanvas(tw, th);
  const octx = out.getContext('2d');
  octx.imageSmoothingEnabled = true; octx.imageSmoothingQuality = 'high';
  octx.drawImage(cur, 0, 0, tw, th);
  return { ...frame, canvas: out };   // geometry stays in original sheet pixels
}

function whiteSilhouette(frame) {
  const c = makeCanvas(frame.canvas.width, frame.canvas.height);
  const cc = c.getContext('2d');
  cc.drawImage(frame.canvas, 0, 0);
  cc.globalCompositeOperation = 'source-in';
  cc.fillStyle = '#fff';
  cc.fillRect(0, 0, c.width, c.height);
  return c;
}

const ART = {};   // filled by loadArt()

async function loadArt() {
  const [pImg, rImg, cImg, gImg, tImg, kpImg, kdImg] = await Promise.all([
    loadImage('assets/Faded_Beard_Chibi_Action_Sprite_Sheet.png'),
    loadImage('assets/Chibi_Rooster_Boss_Animation_Sheet.png'),
    loadImage('assets/Anxious_Girl_in_Silver_Birdcage.png'),
    loadImage('assets/Twin_Pixel_Sprites__Crouching_and_Cheering.png'),
    loadImage('assets/taxi.png'),
    loadImage('assets/kiss_player.png'),
    loadImage('assets/kiss_diana.png'),
  ]);
  const player = sliceSheet(pImg, { name: 'player', expected: 5 });
  const rooster = sliceSheet(rImg, { name: 'rooster', expected: 4, extractProjectile: true });
  const cage = sliceSheet(cImg, { name: 'cage', expected: 1 });
  const girl = sliceSheet(gImg, { name: 'girl', expected: 2 });
  const taxi = sliceSheet(tImg, { name: 'taxi', expected: 1 });
  // kiss poses: body only; Diana's drawn heart touches her lips, so wipe it first
  const kissP = sliceSheet(kpImg, { name: 'kiss_player', expected: 1, bodyOnly: true });
  const kissD = sliceSheet(kdImg, { name: 'kiss_diana', expected: 1, bodyOnly: true, erase: [[240, 310, 420, 432]] });
  paintTaxiSign(taxi.frames[0]);
  if (!rooster.projectile) throw new Error('drumstick not found in rooster sheet');

  // one scale per sheet, so all frames of a character keep the same proportions
  ART.pS = PLAYER_H / player.frames[0].bodyH;
  ART.rS = ROOSTER_H / rooster.frames[0].bodyH;
  ART.cS = CAGE_H / cage.frames[0].h;
  ART.gS = GIRL_H / girl.frames[1].bodyH;

  const k = Math.min(window.devicePixelRatio || 1, 2.5) * 1.25;   // keep extra pixels for hi-dpi screens
  const ds = (f, s) => downscale(f, Math.min(1, s * k));
  const [runA, runB, jump, dizzy, punch] = player.frames.map(f => ds(f, ART.pS));
  ART.player = { runA, runB, jump, dizzy, punch };
  const [idle, thrw, tired, ko] = rooster.frames.map(f => ds(f, ART.rS));
  ART.rooster = { idle, throw: thrw, tired, ko };
  for (const f of Object.values(ART.rooster)) f.white = whiteSilhouette(f);
  ART.drum = ds(rooster.projectile, ART.rS);
  ART.cage = ds(cage.frames[0], ART.cS);
  const [scared, happy] = girl.frames.map(f => ds(f, ART.gS));
  ART.girl = { scared, happy };
  // kiss frames: same height as the normal sprites, feet on the ground
  ART.kpS = PLAYER_H / kissP.frames[0].bodyH;
  ART.kdS = GIRL_H / kissD.frames[0].bodyH;
  ART.kissP = ds(kissP.frames[0], ART.kpS);
  ART.kissD = ds(kissD.frames[0], ART.kdS);
  // lip points in the source images (puckered "3" mouth), relative to body centre / feet
  const KP_LIP = [859, 388], KD_LIP = [424, 360];
  const kp = kissP.frames[0], kd = kissD.frames[0];
  ART.kpLip = { dx: (KP_LIP[0] - kp.sheetCx) * ART.kpS, dy: (kp.sheetBottom - KP_LIP[1]) * ART.kpS };
  ART.kdLip = { dx: (KD_LIP[0] - kd.sheetCx) * ART.kdS, dy: (kd.sheetBottom - KD_LIP[1]) * ART.kdS };
  ART.tS = TAXI_H / taxi.frames[0].bodyH;
  ART.taxi = ds(taxi.frames[0], ART.tS);

  // where the drumstick leaves the rooster's hand, relative to his feet/center
  const t = rooster.frames[1], p = rooster.projectile;
  ART.handDX = (p.sheetCx - t.sheetCx) * ART.rS;
  ART.handDY = (t.sheetBottom - p.sheetCy) * ART.rS;
}

// "סובוקי" on the taxi's white door panel (panel centre in the source image ≈ 675,840)
function paintTaxiSign(frame) {
  const c = frame.canvas.getContext('2d');
  const cx = 675 - frame.sheetX, cy = 842 - frame.sheetY;
  let size = 74;
  c.font = `bold ${size}px ${FONT}`;
  c.direction = 'rtl'; c.textAlign = 'center'; c.textBaseline = 'middle';
  const wText = c.measureText('סובוקי').width;
  if (wText > 225) { size = Math.floor(size * 225 / wText); c.font = `bold ${size}px ${FONT}`; }
  c.fillStyle = '#2b1d0e';
  c.fillText('סובוקי', cx, cy);
}

function drawSprite(f, x, footY, scale, o = {}) {
  const dw = f.w * scale, dh = f.h * scale;
  const dx = x - f.ax * scale, dy = footY - f.ay * scale;
  if (o.alpha !== undefined) ctx.globalAlpha = o.alpha;
  if (o.sx || o.sy) {
    ctx.save();
    ctx.translate(x, footY);
    ctx.scale(o.sx || 1, o.sy || 1);
    ctx.drawImage(f.canvas, -f.ax * scale, -f.ay * scale, dw, dh);
    if (o.flash > 0 && f.white) { ctx.globalAlpha = Math.min(1, o.flash); ctx.drawImage(f.white, -f.ax * scale, -f.ay * scale, dw, dh); }
    ctx.restore();
  } else {
    ctx.drawImage(f.canvas, dx, dy, dw, dh);
    if (o.flash > 0 && f.white) {
      const a = ctx.globalAlpha;
      ctx.globalAlpha = a * Math.min(1, o.flash);
      ctx.drawImage(f.white, dx, dy, dw, dh);
      ctx.globalAlpha = a;
    }
  }
  ctx.globalAlpha = 1;
}

// ============================================================================
//  Sound (WebAudio, synthesized)
// ============================================================================

const Sound = {
  ac: null, master: null,
  muted: localStorage.getItem('diana_muted') === '1',
  hussData: null, hussBuf: null,
  // runs inside the first tap/key press: creating + resuming the context and playing a
  // silent buffer there is what unlocks audio on iPhone Safari
  init() {
    if (!this.ac) {
      try {
        this.ac = new (window.AudioContext || window.webkitAudioContext)();
        this.master = this.ac.createGain();
        this.master.gain.value = this.muted ? 0 : 0.6;
        this.master.connect(this.ac.destination);
        const silent = this.ac.createBufferSource();
        silent.buffer = this.ac.createBuffer(1, 1, 22050);
        silent.connect(this.ac.destination); silent.start(0);
      } catch (e) { this.ac = null; }
      this.decodeSamples();
    }
    if (this.ac && this.ac.state !== 'running' && this.ac.resume) this.ac.resume();
  },
  // the mp3 is fetched at page load; decode it as soon as there is an AudioContext
  decodeSamples() {
    if (!this.ac || !this.hussData || this.hussBuf) return;
    const data = this.hussData; this.hussData = null;
    const done = buf => { this.hussBuf = buf; };
    try {
      const pr = this.ac.decodeAudioData(data, done, () => {});   // callback form for old Safari
      if (pr && pr.then) pr.then(done).catch(() => {});
    } catch (e) {}
  },
  huss() {
    if (!this.ac || this.muted || !this.hussBuf) return;
    const src = this.ac.createBufferSource();
    src.buffer = this.hussBuf;
    src.playbackRate.value = 0.95 + Math.random() * 0.10;        // 0.95–1.05
    const g = this.ac.createGain(); g.gain.value = 1.4;
    src.connect(g); g.connect(this.master);
    src.start(0);
  },
  toggle() {
    this.muted = !this.muted;
    localStorage.setItem('diana_muted', this.muted ? '1' : '0');
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.6;
  },
  tone(freq, dur, type = 'square', vol = 0.2, slideTo = 0, delay = 0) {
    if (!this.ac || this.muted) return;
    const t = this.ac.currentTime + delay;
    const o = this.ac.createOscillator(), g = this.ac.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  },
  noise(dur, vol = 0.3, freq = 1000, delay = 0) {
    if (!this.ac || this.muted) return;
    const t = this.ac.currentTime + delay;
    const len = Math.ceil(this.ac.sampleRate * dur);
    const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const s = this.ac.createBufferSource(); s.buffer = buf;
    const f = this.ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = this.ac.createGain(); g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t);
  },
  jump() { this.tone(380, 0.16, 'square', 0.12, 760); },
  throw() { this.tone(900, 0.09, 'triangle', 0.06, 450); },
  hit() { this.noise(0.25, 0.35, 900); this.tone(300, 0.35, 'sawtooth', 0.14, 70); },
  punch() { this.noise(0.14, 0.55, 1600); this.tone(170, 0.14, 'square', 0.22, 55); },
  ko() { this.noise(0.4, 0.6, 700); this.tone(220, 0.5, 'sawtooth', 0.18, 40); },
  thud() { this.noise(0.18, 0.4, 400); this.tone(90, 0.18, 'sine', 0.3, 45); },
  pop() { this.noise(0.2, 0.3, 3000); this.tone(600, 0.12, 'sine', 0.15, 1200); },
  win() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) =>
      this.tone(f, i === 5 ? 0.5 : 0.16, 'triangle', 0.2, 0, i * 0.13));
  },
  lose() { [392, 330, 262].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.18, 0, i * 0.22)); },
  blip() { this.tone(540 + Math.random() * 90, 0.035, 'square', 0.025); },
  next() { this.tone(880, 0.06, 'triangle', 0.07, 1100); },
  kiss() {
    this.tone(700, 0.10, 'sine', 0.10, 1300);
    this.tone(900, 0.14, 'sine', 0.08, 1700, 0.13);
    this.noise(0.05, 0.05, 5000, 0.1);
  },
  brake() { this.tone(1300, 0.18, 'triangle', 0.04, 900); },
  engine(dur, f0, f1) {
    if (!this.ac || this.muted) return;
    const t = this.ac.currentTime;
    const lp = this.ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520;
    const g = this.ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.15);
    g.gain.setValueAtTime(0.16, t + dur - 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lp.connect(g); g.connect(this.master);
    for (const [type, mul, vol] of [['sawtooth', 1, 1], ['square', 0.5, 0.5]]) {
      const o = this.ac.createOscillator(), og = this.ac.createGain();
      o.type = type; og.gain.value = vol;
      o.frequency.setValueAtTime(f0 * mul, t);
      o.frequency.linearRampToValueAtTime(f1 * mul, t + dur);
      // rumble
      const lfo = this.ac.createOscillator(), lg = this.ac.createGain();
      lfo.frequency.value = 18; lg.gain.value = 6 * mul;
      lfo.connect(lg); lg.connect(o.frequency);
      o.connect(og); og.connect(lp);
      o.start(t); o.stop(t + dur + 0.05); lfo.start(t); lfo.stop(t + dur + 0.05);
    }
  },
};

// preload the punch sample right away so the first punch has no delay
fetch('assets/huss.mp3').then(r => r.ok ? r.arrayBuffer() : null).then(buf => {
  if (!buf) return;
  Sound.hussData = buf;
  Sound.decodeSamples();
}).catch(() => {});

// ============================================================================
//  Game state
// ============================================================================

let state = 'loading';     // loading | error | title | intro | dodge | tired | recover | win | final | lose
let errorText = '';
let time = 0;              // global clock
let stateT = 0;            // time in current state
let player, rooster, cage, girl, drums, particles, shake, groundX, clouds, hills;
let dodgeT, nextThrow, lastThrowT, lastLane, punchCooldown, buttons;
let round, roundLen, roosterHP, ending, taxi;
let dialog = null;          // active speech bubble that waits for a tap

function resetWorld() {
  player = { x: PLAYER_X, h: 0, vy: 0, onGround: true, hearts: MAX_HEARTS,
             dizzy: 0, invuln: 0, jumpBuf: 0, punchT: 0, targetX: PLAYER_X, walking: false, arrived: false,
             face: 1, kbV: 0, alpha: 1, kissing: false };
  rooster = { x: ROOSTER_X, throwAnim: 0, flash: 0, wobble: 0, ko: false, koT: 0 };
  cage = { falling: false, x: CAGE_X, y: CAGE_TOP, vx: 0, vy: 0, rot: 0, vrot: 0,
           bounces: 0, landed: false, landT: 0, opened: false, gone: 0 };
  girl = { show: false, t: 0, x: 0, hop: 0, hopT: 0, alpha: 1, kissing: false };
  drums = []; particles = []; shake = { t: 0, dur: 1, mag: 0 };
  dodgeT = 0; nextThrow = 1.2; lastThrowT = -10; lastLane = 'low';
  punchCooldown = 0; buttons = [];
  round = 0; roundLen = ROUND_MIN; roosterHP = ROOSTER_HP;
  ending = { phase: 'none', t: 0 }; taxi = null; dialog = null;
}

function initScenery() {
  groundX = 0;
  clouds = [];
  for (let i = 0; i < 6; i++) clouds.push(newCloud(Math.random() * W));
  hills = 0;
}
function newCloud(x) {
  return { x, y: 40 + Math.random() * 170, s: 0.6 + Math.random() * 0.8, k: 0.25 + Math.random() * 0.35 };
}

function setState(s) { state = s; stateT = 0; buttons = []; }

function startGame() { resetWorld(); startRound(); }        // retry: straight back into the fight

// intro cutscene, then round 1
function startIntro() {
  resetWorld();
  setState('intro');
  say('rooster', 'אתה בחיים לא תצליח לשחרר את דיאנה!', () =>
    say('dianaCage', 'הצילו ליאמיייי!', () =>
      say('player', 'אל תדאגי, אני אציל אותך מאמי!', () => startRound())));
}

// ---- speech bubbles that wait for a tap (typewriter + "הבא")
function say(who, text, onDone) {
  dialog = { who, text, chars: Array.from(text), t: 0, onDone };
}
const dialogComplete = () => dialog && dialog.t * TYPE_CPS >= dialog.chars.length;
function advanceDialog() {
  if (!dialog || dialog.t < 0.15) return;
  if (!dialogComplete()) { dialog.t = dialog.chars.length / TYPE_CPS + 0.01; return; }
  const d = dialog;
  dialog = null;
  Sound.next();
  if (d.onDone) d.onDone();
}

function startRound() {
  round++;
  roundLen = rand(ROUND_MIN, ROUND_MAX);
  dodgeT = 0; nextThrow = 1.1; lastThrowT = -10; lastLane = 'low';
  player.x = PLAYER_X; player.face = 1; player.walking = false; player.arrived = false;
  player.kbV = 0; player.jumpBuf = 0;
  setState('dodge');
}

// difficulty 0..~1.15: rises a little within a round and a step every round
function difficulty() {
  return clamp((round - 1) / 5 + 0.25 * clamp(dodgeT / roundLen, 0, 1), 0, 1.15);
}

// ============================================================================
//  Input
// ============================================================================

function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}
const MUTE_BTN = { x: W - 58, y: 14, w: 44, h: 44 };
const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

// on-screen action buttons (mobile-game style)
const PAD_R = 55;
const PADS = {
  jump:  { x: 92,     y: H - 88, label: 'קפוץ', pressT: 0, enabled: () => state === 'dodge' && player.loseT === undefined },
  punch: { x: W - 92, y: H - 88, label: 'הרבץ', pressT: 0, enabled: () => punchWindowOpen() },
};
const padsVisible = () => !dialog && (state === 'dodge' || state === 'tired' || state === 'recover');
const inPad = (p, pad) => Math.hypot(p.x - pad.x, p.y - pad.y) <= PAD_R + 18;

canvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  Sound.init();
  const p = toLogical(e);
  if (inRect(p, { x: MUTE_BTN.x - 8, y: MUTE_BTN.y - 8, w: MUTE_BTN.w + 16, h: MUTE_BTN.h + 16 })) { Sound.toggle(); return; }
  if (dialog) { advanceDialog(); return; }
  for (const b of buttons) if (b.ready() && inRect(p, b)) { b.onClick(); return; }
  if (state === 'title') { startIntro(); return; }
  if (padsVisible()) {
    if (inPad(p, PADS.jump)) doJump();
    else if (inPad(p, PADS.punch)) doPunch();
  }
}, { passive: false });
canvas.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

window.addEventListener('keydown', e => {
  const k = e.code;
  const isJump = k === 'Space' || k === 'ArrowUp' || k === 'KeyW';
  const isPunch = k === 'KeyF' || k === 'ArrowRight';
  const isEnter = k === 'Enter' || k === 'NumpadEnter';
  if (k === 'KeyM') { Sound.init(); Sound.toggle(); return; }
  if (!isJump && !isPunch && !isEnter) return;
  e.preventDefault();
  if (e.repeat) return;
  Sound.init();
  if (dialog) { advanceDialog(); return; }
  const b = buttons.find(b => b.ready());
  if (b && (isEnter || isJump)) { b.onClick(); return; }
  if (state === 'title') { startIntro(); return; }
  if (isJump) doJump();
  else if (isPunch) doPunch();
});

function doJump() {
  PADS.jump.pressT = 0.15;
  if (PADS.jump.enabled()) player.jumpBuf = JUMP_BUFFER;
}
function doPunch() {
  PADS.punch.pressT = 0.15;
  if (!punchWindowOpen()) return;
  Sound.huss();                       // every press of the punch button
  if (punchCooldown <= 0) punch();    // the cooldown decides whether it counts
}
function punchWindowOpen() {
  return state === 'tired' && player.arrived && stateT < TIRED_TIME && roosterHP > 0;
}

// ============================================================================
//  Update
// ============================================================================

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

function addShake(mag, dur) { shake = { t: dur, dur, mag }; }

function playerHitbox() {
  const feet = GROUND - player.h;
  const top = feet - (player.onGround ? 126 : 114);
  return { x: player.x - 22, y: top, w: 44, h: (feet - 16) - top };
}

function circleRect(cx, cy, r, b) {
  const nx = clamp(cx, b.x, b.x + b.w), ny = clamp(cy, b.y, b.y + b.h);
  return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
}

function updatePlayerPhysics(dt) {
  if (player.jumpBuf > 0) player.jumpBuf -= dt;
  if (player.jumpBuf > 0 && player.onGround && player.dizzy <= 0) {
    player.vy = JUMP_V; player.onGround = false; player.jumpBuf = 0;
    Sound.jump();
  }
  if (!player.onGround) {
    player.h += player.vy * dt;
    player.vy -= GRAVITY * dt;
    if (player.h <= 0) {
      player.h = 0; player.vy = 0; player.onGround = true;
      dust(player.x, GROUND, 5);
    }
  }
  if (player.dizzy > 0) player.dizzy -= dt;
  if (player.invuln > 0) player.invuln -= dt;
}

function throwDrumstick(diff) {
  const sinceLast = dodgeT - lastThrowT;
  let lane = 'low';
  if (dodgeT > 3 && sinceLast >= 0.95 && lastLane !== 'high' && Math.random() < 0.3) lane = 'high';
  const speed = lerp(440, 600, diff);
  const sx = rooster.x + ART.handDX, sy = GROUND - ART.handDY;
  drums.push({ x: sx, y: sy, startY: sy, lane, laneY: lane === 'low' ? LOW_LANE : HIGH_LANE,
               vx: -speed, traveled: 0, rot: 0, spin: -rand(11, 15), hit: false, vy: 0, alpha: 1 });
  lastThrowT = dodgeT; lastLane = lane;
  rooster.throwAnim = 0.18;
  Sound.throw();
  // next interval: 0.6–1.2 s, getting shorter every round
  let iv = rand(lerp(0.9, 0.6, diff), lerp(1.2, 0.85, diff));
  iv = Math.max(0.6, iv);
  if (lane === 'high') iv = Math.max(iv, 0.8);
  nextThrow = iv;
}

function updateDrums(dt, canHurt) {
  const hb = playerHitbox();
  for (const d of drums) {
    if (d.hit || !canHurt) {
      d.vy += 1600 * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.rot += d.spin * dt;
      d.alpha -= dt * 1.2;
      continue;
    }
    d.x += d.vx * dt;
    d.traveled += -d.vx * dt;
    const p = Math.max(0, 1 - d.traveled / 210);
    d.y = d.laneY + (d.startY - d.laneY) * p * p;
    d.rot += d.spin * dt;
    if (player.invuln <= 0 && circleRect(d.x, d.y, DRUM_R, hb)) {
      d.hit = true; d.vx = 220; d.vy = -420;
      hurtPlayer();
    }
  }
  drums = drums.filter(d => d.x > -80 && d.x < W + 80 && d.alpha > 0 && d.y < H + 60);
}

function hurtPlayer() {
  player.hearts--;
  player.dizzy = 0.7; player.invuln = 1.2; player.jumpBuf = 0;
  Sound.hit();
  addShake(7, 0.3);
  for (let i = 0; i < 6; i++) particles.push({ type: 'star', x: player.x + rand(-20, 20), y: GROUND - player.h - 120,
    vx: rand(-160, 160), vy: rand(-260, -80), life: 0.7, max: 0.7, rot: rand(0, 6), size: rand(8, 13) });
  if (player.hearts <= 0) { player.loseT = 0.8; }
}

function dust(x, y, n) {
  for (let i = 0; i < n; i++) particles.push({ type: 'dust', x: x + rand(-25, 25), y: y - 4,
    vx: rand(-60, 60), vy: rand(-60, -10), life: 0.45, max: 0.45, size: rand(5, 10), color: '#d8c39a' });
}

function punch() {
  if (punchCooldown > 0 || roosterHP <= 0) return;
  punchCooldown = PUNCH_TIME;
  roosterHP = Math.max(0, roosterHP - 1);
  const isKO = roosterHP <= 0;
  player.punchT = PUNCH_TIME;
  rooster.flash = 1; rooster.wobble = 1;
  const fx = player.x + (ART.player.punch.bodyR - ART.player.punch.ax) * ART.pS;
  const fy = GROUND - 92;
  particles.push({ type: 'pow', x: fx + 10, y: fy - 20, vx: 0, vy: -30, life: 0.5, max: 0.5,
                   rot: rand(-0.3, 0.3), text: isKO ? 'K.O.!' : 'POW!' });
  for (let i = 0; i < 8; i++) particles.push({ type: 'spark', x: fx, y: fy, vx: rand(-60, 320), vy: rand(-280, 200),
    life: 0.35, max: 0.35, size: rand(3, 6) });
  for (let i = 0; i < 3; i++) particles.push({ type: 'feather', x: fx + 30, y: fy + rand(-40, 20), vx: rand(40, 200),
    vy: rand(-200, -60), life: 1.4, max: 1.4, rot: rand(0, 6), size: rand(10, 16), seed: i });
  addShake(isKO ? 16 : 10, isKO ? 0.45 : 0.22);
  if (isKO) { Sound.ko(); startWin(); }
  else Sound.punch();
}

function startWin() {
  setState('win');
  rooster.ko = true; rooster.koT = 0;
  ending = { phase: 'ko', t: 0 };
}

function update(dt) {
  time += dt; stateT += dt;
  if (shake.t > 0) shake.t -= dt;

  // scenery
  const running = state === 'dodge' || state === 'title';
  const scroll = running ? 380 : 0;
  groundX = (groundX + scroll * dt) % 1000;
  hills = (hills + scroll * 0.25 * dt) % 4000;
  for (const c of clouds) {
    c.x -= (12 + scroll * c.k * 0.4) * dt;
    if (c.x < -180) Object.assign(c, newCloud(W + 150 + Math.random() * 200));
  }

  // cage swing (until it falls)
  if (!cage.falling) cage.rot = Math.sin(time * 1.6) * 0.06 + Math.sin(time * 0.7) * 0.015;

  if (rooster.throwAnim > 0) rooster.throwAnim -= dt;
  if (rooster.flash > 0) rooster.flash -= dt * 6;
  if (rooster.wobble > 0) rooster.wobble -= dt * 5;
  if (player.punchT > 0) player.punchT -= dt;
  if (punchCooldown > 0) punchCooldown -= dt;

  for (const pad of Object.values(PADS)) if (pad.pressT > 0) pad.pressT -= dt;
  if (dialog) {
    const before = Math.floor(dialog.t * TYPE_CPS);
    dialog.t += dt;
    const now = Math.floor(dialog.t * TYPE_CPS);
    if (now > before && now <= dialog.chars.length && now % 2 === 0) Sound.blip();
  }

  if (state === 'dodge') {
    dodgeT += dt;
    updatePlayerPhysics(dt);
    if (player.loseT === undefined && dodgeT < roundLen - 1.0) {
      nextThrow -= dt;
      if (nextThrow <= 0) throwDrumstick(difficulty());
    }
    updateDrums(dt, player.loseT === undefined);
    if (player.loseT !== undefined) {
      player.loseT -= dt;
      if (player.loseT <= 0) { setState('lose'); Sound.lose(); makeLoseButtons(); }
    } else if (dodgeT >= roundLen && player.onGround) {
      setState('tired');
      player.jumpBuf = 0;
      player.targetX = rooster.x + (ART.rooster.tired.bodyL - ART.rooster.tired.ax) * ART.rS
                       - (ART.player.punch.bodyR - ART.player.punch.ax) * ART.pS + 22;
      player.walking = true;
    }
  } else if (state === 'tired') {
    updatePlayerPhysics(dt);
    updateDrums(dt, false);
    if (player.onGround && player.walking) {
      player.x = Math.min(player.targetX, player.x + 420 * dt);
      if (player.x >= player.targetX) { player.walking = false; player.arrived = true; }
    }
    if (stateT >= TIRED_TIME) startRecover();
  } else if (state === 'recover') {
    updateRecover(dt);
  } else if (state === 'win') {
    updateWin(dt);
  } else if (state === 'final') {
    if (Math.random() < dt * 9) floatHeart(rand(30, W - 30), H + 20, rand(14, 30), rand(-120, -60), 5);
  } else if (state === 'lose') {
    updateDrums(dt, false);
  }

  for (const p of particles) {
    p.life -= dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.type === 'dust') { p.vy *= 0.9; }
    if (p.type === 'star' || p.type === 'spark') p.vy += 700 * dt;
    if (p.type === 'feather') { p.vy += 160 * dt; p.vx *= 0.97; p.rot += dt * 3; }
    if (p.type === 'puff') { p.vx *= 0.9; p.vy *= 0.9; p.size += dt * 40; }
    if (p.type === 'heart') { p.x += Math.sin(time * 3 + p.seed) * 30 * dt; }
    if (p.type === 'exhaust') { p.vx *= 0.95; p.vy *= 0.95; p.size += dt * 30; }
    if (p.rot !== undefined && p.type === 'star') p.rot += dt * 8;
  }
  particles = particles.filter(p => p.life > 0);
}

function startRecover() {
  setState('recover');
  player.arrived = false;
  rooster.recoverPushed = false;
}

// rooster recovers, shoves the player back, player runs home, next round starts
function updateRecover(dt) {
  if (!rooster.recoverPushed && stateT > 0.45) {
    rooster.recoverPushed = true;
    rooster.wobble = 1;
    player.kbV = -620; player.vy = 430; player.onGround = false; player.dizzy = 0.4;
    Sound.thud(); addShake(6, 0.2);
    for (let i = 0; i < 6; i++) particles.push({ type: 'puff', x: player.x + 40, y: GROUND - 80 + rand(-30, 30),
      vx: rand(-40, 120), vy: rand(-80, 40), life: 0.4, max: 0.5, size: rand(10, 18) });
  }
  if (player.kbV < 0) {
    player.x = Math.max(PLAYER_X, player.x + player.kbV * dt);
    player.kbV = Math.min(0, player.kbV + 1500 * dt);
  }
  updatePlayerPhysics(dt);
  if (rooster.recoverPushed && player.kbV === 0 && player.onGround && player.dizzy <= 0) {
    if (player.x > PLAYER_X) {
      player.walking = true; player.face = -1;
      player.x = Math.max(PLAYER_X, player.x - 420 * dt);
    } else {
      player.walking = false; player.face = 1;
      if (stateT > 1.4) startRound();
    }
  }
}

function floatHeart(x, y, size, vy, life = 3.2) {
  particles.push({ type: 'heart', x, y, vx: 0, vy, life, max: life, size, seed: rand(0, 9) });
}

function updateWin(dt) {
  const t = stateT;
  rooster.koT += dt;
  rooster.x = lerp(ROOSTER_X, ROOSTER_X + 18, Math.min(1, rooster.koT / 0.35) ** 0.5);

  // player steps back
  if (t > 0.6 && t < 0.6 + dt * 1.5) { player.targetX = 400; player.walking = true; }
  if (player.walking && ending.phase !== 'board') {
    player.face = -1;
    player.x = Math.max(player.targetX, player.x - 300 * dt);
    if (player.x <= player.targetX) { player.walking = false; player.face = 1; }
  }
  updatePlayerPhysics(dt);

  // cage falls
  if (t > 0.9 && !cage.falling) {
    cage.falling = true; cage.vx = -150; cage.vy = -60; cage.vrot = -cage.rot * 2 - 0.4;
    Sound.tone(1400, 0.08, 'square', 0.08, 2000);
    for (let i = 0; i < 4; i++) particles.push({ type: 'spark', x: CAGE_X, y: CAGE_TOP + 6, vx: rand(-120, 120),
      vy: rand(-200, 0), life: 0.4, max: 0.4, size: 4 });
  }
  if (cage.falling && !cage.landed) {
    cage.vy += 2200 * dt;
    cage.x += cage.vx * dt; cage.y += cage.vy * dt;
    cage.rot += cage.vrot * dt;
    cage.vrot += (-cage.rot * 30 - cage.vrot * 4) * dt;
    if (cage.y + CAGE_H >= GROUND) {
      cage.y = GROUND - CAGE_H;
      cage.bounces++;
      Sound.thud(); dust(cage.x, GROUND, 10); addShake(6, 0.2);
      if (cage.bounces >= 3 || Math.abs(cage.vy) < 200) {
        cage.landed = true; cage.vx = 0; cage.vy = 0; cage.rot = 0; cage.landT = 0;
      } else {
        cage.vy = -cage.vy * 0.38; cage.vx *= 0.5; cage.vrot *= -0.6;
      }
    }
  }
  if (cage.landed && !cage.opened) {
    cage.landT += dt;
    cage.rot = Math.sin(cage.landT * 40) * 0.03 * Math.max(0, 1 - cage.landT * 3);
    if (cage.landT > 0.45) {
      cage.opened = true;
      Sound.pop();
      const cy = GROUND - CAGE_H * 0.45;
      for (let i = 0; i < 18; i++) {
        const a = rand(0, Math.PI * 2), sp = rand(80, 260);
        particles.push({ type: 'puff', x: cage.x + Math.cos(a) * 20, y: cy + Math.sin(a) * 30,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.7, life: rand(0.5, 0.8), max: 0.8, size: rand(18, 32) });
      }
      girl.show = true; girl.t = 0; girl.x = cage.x;
      setTimeout(() => Sound.win(), 150);
    }
  }
  if (cage.opened) cage.gone = Math.min(1, cage.gone + dt * 5);
  if (girl.show) girl.t += dt;

  // ---- ending script
  ending.t += dt;
  const E = ending;
  const go = phase => { E.phase = phase; E.t = 0; };
  if (E.phase === 'ko') {
    if (girl.show && girl.t > 0.9 && !player.walking) go('hop');
  } else if (E.phase === 'hop') {                       // Diana hops to the player
    // where Diana stands so that her lips almost touch his (4 px gap)
    const kissX = player.x + ART.kpLip.dx + 4 - ART.kdLip.dx;
    girl.hopT += dt;
    girl.x -= 175 * dt;
    girl.hop = Math.abs(Math.sin(girl.hopT * Math.PI / 0.32)) * 26;
    if (girl.x <= kissX + 20) {
      girl.x = kissX; girl.hop = 0;
      player.kissing = girl.kissing = true;
      go('kiss');
      Sound.kiss();
    }
  } else if (E.phase === 'kiss') {                       // hold the kiss ~2 s
    const lx = player.x + ART.kpLip.dx + 2;
    const ly = GROUND + 4 - (ART.kpLip.dy + ART.kdLip.dy) / 2;
    if (Math.random() < dt * 5) floatHeart(lx + rand(-10, 10), ly - 12, rand(8, 14), rand(-80, -45), 1.8);
    if (E.t > 1.0 && !E.kiss2) { E.kiss2 = true; Sound.kiss(); }
    if (E.t > 2.0) { player.kissing = girl.kissing = false; go('part'); }
  } else if (E.phase === 'part') {                       // back to normal frames, small step back
    girl.hopT += dt;
    girl.x = Math.min(player.x + 112, girl.x + 160 * dt);
    girl.hop = girl.x < player.x + 112 ? Math.abs(Math.sin(girl.hopT * Math.PI / 0.32)) * 14 : 0;
    if (E.t > 0.45) {
      girl.hop = 0;
      go('talk');
      say('diana', 'הצלת אותי!! אתה כזה סקסי חזק חתיך ומוכשר, בוא נחזור הביתה', () => {
        go('taxiIn');
        taxi = { x: W + 190, stopX: girl.x + 235, vx: 0, startX: W + 190 };
        Sound.engine(2.0, 70, 48);
      });
    }
  } else if (E.phase === 'taxiIn') {                     // taxi drives in from the right and stops
    const k = clamp(E.t / 1.9, 0, 1);
    taxi.x = lerp(taxi.startX, taxi.stopX, 1 - (1 - k) ** 3);
    exhaust(dt);
    if (k >= 1) { Sound.brake(); go('board'); }
  } else if (E.phase === 'board') {                      // both walk in and fade
    const door = taxi.x - 30;
    player.walking = true; player.face = 1;
    player.x = Math.min(door - 20, player.x + 230 * dt);
    girl.x = Math.min(door + 10, girl.x + 150 * dt);
    girl.hopT += dt; girl.hop = Math.abs(Math.sin(girl.hopT * Math.PI / 0.32)) * 14;
    player.alpha = girl.alpha = clamp(1 - (E.t - 0.25) / 0.8, 0, 1);
    if (E.t > 1.25) {
      player.walking = false; girl.hop = 0;
      Sound.thud(); go('leave'); Sound.engine(2.4, 55, 120);
    }
  } else if (E.phase === 'leave') {                      // drive off to the left
    if (E.t > 0.35) { taxi.vx -= 900 * dt; taxi.x += taxi.vx * dt; }
    exhaust(dt);
    if (taxi.x < -280) {
      particles = particles.filter(p => p.type !== 'exhaust');
      setState('final');
      buttons.push(makeButton('שחק שוב', W / 2 - 110, 360, 220, 64, () => startIntro(), 1.0));
    }
  }
}

function exhaust(dt) {
  if (!taxi || Math.random() > dt * 22) return;
  const f = ART.taxi, s = ART.tS;
  const rx = taxi.x + (f.bodyR - f.ax) * s - 6;
  particles.push({ type: 'exhaust', x: rx, y: GROUND - 22, vx: rand(30, 90), vy: rand(-40, -10),
    life: 0.6, max: 0.6, size: rand(6, 10) });
}

function makeButton(label, x, y, w, h, onClick, delay = 0.4) {
  const born = time;
  return { label, x, y, w, h, onClick, born, ready: () => time - born > delay };
}
function makeLoseButtons() {
  buttons.push(makeButton('נסה שוב', W / 2 - 100, 330, 200, 62, () => startGame(), 0.5));
}

// ============================================================================
//  Render
// ============================================================================

function setFont(size) { ctx.font = `bold ${size}px ${FONT}`; ctx.direction = 'rtl'; }

function text(str, x, y, size, fill = '#fff', stroke = '#2b1d0e', lw = 6, align = 'center') {
  setFont(size);
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.strokeText(str, x, y); }
  ctx.fillStyle = fill; ctx.fillText(str, x, y);
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function heartPath(x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.35);
  ctx.bezierCurveTo(x - s * 0.5, y + s * 0.65, x, y + s * 0.85, x, y + s);
  ctx.bezierCurveTo(x, y + s * 0.85, x + s * 0.5, y + s * 0.65, x + s * 0.5, y + s * 0.35);
  ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.35);
  ctx.closePath();
}

function drawBackground() {
  const g = ctx.createLinearGradient(0, 0, 0, GROUND);
  g.addColorStop(0, '#6ec6ff'); g.addColorStop(1, '#d6f1ff');
  ctx.fillStyle = g; ctx.fillRect(-30, -30, W + 60, GROUND + 30);   // oversized: screen shake never shows edges

  // sun
  ctx.fillStyle = 'rgba(255,240,150,.9)';
  ctx.beginPath(); ctx.arc(110, 120, 38, 0, Math.PI * 2); ctx.fill();

  // clouds
  for (const c of clouds) {
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.beginPath();
    const s = c.s;
    ctx.ellipse(c.x, c.y, 50 * s, 20 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(c.x - 30 * s, c.y + 4 * s, 32 * s, 16 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(c.x + 20 * s, c.y - 12 * s, 30 * s, 22 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(c.x + 45 * s, c.y + 4 * s, 26 * s, 13 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // far hills (parallax)
  ctx.fillStyle = '#9ad08a';
  ctx.beginPath(); ctx.moveTo(0, GROUND);
  for (let x = 0; x <= W; x += 16) {
    const wx = x + hills;
    ctx.lineTo(x, GROUND - 60 - Math.sin(wx * 0.006) * 28 - Math.sin(wx * 0.017) * 12);
  }
  ctx.lineTo(W + 30, GROUND - 60); ctx.lineTo(W + 30, GROUND); ctx.lineTo(-30, GROUND); ctx.lineTo(-30, GROUND - 60); ctx.fill();

  // ground
  ctx.fillStyle = '#6cbf4f'; ctx.fillRect(-30, GROUND, W + 60, 12);
  ctx.fillStyle = '#4f9a39'; ctx.fillRect(-30, GROUND + 10, W + 60, 3);
  ctx.fillStyle = '#c9a26b'; ctx.fillRect(-30, GROUND + 13, W + 60, H - GROUND + 30);
  ctx.fillStyle = '#b08852';
  for (let i = -1; i < 14; i++) {
    const x = i * 80 - (groundX % 80);
    ctx.fillRect(x, GROUND + 26, 34, 4);
    ctx.fillRect(x + 44, GROUND + 44, 18, 4);
  }
  ctx.fillStyle = '#9b7444';
  for (let i = -1; i < 8; i++) {
    const x = i * 150 - ((groundX * 1) % 150) + 60;
    ctx.beginPath(); ctx.ellipse(x, GROUND + 36, 5, 3, 0, 0, Math.PI * 2); ctx.fill();
  }
}

function drawCage() {
  if (cage.gone >= 1) return;
  const f = ART.cage, s = ART.cS;
  ctx.save();
  if (!cage.falling) {
    // chain from above the screen, cage rotates around the pivot
    ctx.translate(CAGE_X, CAGE_PIVOT_Y);
    ctx.rotate(cage.rot);
    drawChain(0, 0, CAGE_TOP - CAGE_PIVOT_Y + 4);
    ctx.drawImage(f.canvas, -f.w * s / 2, CAGE_TOP - CAGE_PIVOT_Y, f.w * s, f.h * s);
  } else {
    const cx = cage.x, cy = cage.y + CAGE_H / 2;
    ctx.translate(cx, cy);
    ctx.rotate(cage.rot);
    const k = 1 + cage.gone * 0.25;
    ctx.scale(k, k);
    ctx.globalAlpha = 1 - cage.gone;
    ctx.drawImage(f.canvas, -f.w * s / 2, -CAGE_H / 2, f.w * s, f.h * s);
  }
  ctx.restore();
  // snapped chain stub still hanging
  if (cage.falling) {
    ctx.save(); ctx.translate(CAGE_X, CAGE_PIVOT_Y);
    drawChain(0, 0, CAGE_TOP - CAGE_PIVOT_Y - 6);
    ctx.restore();
  }
}

function drawChain(x, y, len) {
  ctx.strokeStyle = '#777d86'; ctx.lineWidth = 3;
  for (let yy = y; yy < y + len; yy += 10) {
    ctx.beginPath(); ctx.ellipse(x, yy + 5, 3.5, 6, 0, 0, Math.PI * 2); ctx.stroke();
  }
}

function drawRooster() {
  const R = ART.rooster;
  let f = R.idle, o = {};
  if (rooster.ko) f = R.ko;
  else if (state === 'tired' || state === 'win') f = R.tired;
  else if (state === 'dodge' && (rooster.throwAnim > 0 || nextThrow < 0.14) && player.loseT === undefined
           && dodgeT < roundLen - 0.9) f = R.throw;

  if (f === R.idle) o.sy = 1 + Math.sin(time * 5) * 0.015;
  if (f === R.tired) o.sy = 1 + Math.sin(time * 3) * 0.03;
  if (rooster.wobble > 0) { o.sx = 1 - rooster.wobble * 0.08; o.sy = (o.sy || 1) + rooster.wobble * 0.05; }
  o.flash = rooster.flash;
  const x = rooster.x + (rooster.wobble > 0 ? rooster.wobble * 10 : 0);
  drawSprite(f, x, GROUND + 2, ART.rS, o);
}

// ---- speech bubbles ------------------------------------------------------
function speakerGeo(who) {
  switch (who) {
    case 'rooster':   return { ax: rooster.x - 70, ay: GROUND - 190, bx: 440, by: 175 };
    case 'dianaCage': return { ax: CAGE_X - 45 + Math.sin(cage.rot) * 150, ay: 120, bx: 470, by: 95 };
    case 'player':    return { ax: player.x + 25, ay: GROUND - 150, bx: player.x + 250, by: GROUND - 255 };
    case 'diana':     return { ax: girl.x - 5, ay: GROUND - 150, bx: girl.x + 70, by: GROUND - 255 };
    case 'roosterTired': return { ax: rooster.x - 75, ay: GROUND - 180, bx: rooster.x - 215, by: GROUND - 292 };
  }
}

// rounded bubble, tail toward the speaker, RTL typewriter text, optional "הבא"
function drawBubble(str, shown, g, showNext) {
  const size = 26, lh = 34, pad = 20;
  const lines = wrapLines(str, 440, size);
  setFont(size);
  const tw = Math.max(...lines.map(l => ctx.measureText(l).width));
  const w = Math.max(tw + pad * 2, showNext ? 160 : 0);
  const h = lines.length * lh + pad * 2 - 6 + (showNext ? 30 : 0);
  const x = clamp(g.bx - w / 2, 8, W - 8 - w), y = clamp(g.by - h / 2, 8, H - 8 - h);

  // tail: from the bubble edge facing the speaker, toward the speaker
  let b1, b2, bc;
  if (g.ay > y + h) { const cx = clamp(g.ax, x + 30, x + w - 30); bc = [cx, y + h]; b1 = [cx - 13, y + h - 4]; b2 = [cx + 13, y + h - 4]; }
  else if (g.ay < y) { const cx = clamp(g.ax, x + 30, x + w - 30); bc = [cx, y]; b1 = [cx - 13, y + 4]; b2 = [cx + 13, y + 4]; }
  else if (g.ax < x) { const cy = clamp(g.ay, y + 20, y + h - 20); bc = [x, cy]; b1 = [x + 4, cy - 12]; b2 = [x + 4, cy + 12]; }
  else { const cy = clamp(g.ay, y + 20, y + h - 20); bc = [x + w, cy]; b1 = [x + w - 4, cy - 12]; b2 = [x + w - 4, cy + 12]; }
  const dx = g.ax - bc[0], dy = g.ay - bc[1], dist = Math.hypot(dx, dy) || 1;
  const len = clamp(dist - 8, 14, 58);
  const tip = [bc[0] + dx / dist * len, bc[1] + dy / dist * len];

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.18)'; ctx.shadowOffsetY = 4; ctx.shadowBlur = 6;
  roundRect(x, y, w, h, 22); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.restore();
  roundRect(x, y, w, h, 22); ctx.lineWidth = 3; ctx.strokeStyle = '#2b1d0e'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(...b1); ctx.lineTo(...tip); ctx.lineTo(...b2); ctx.closePath();
  ctx.fillStyle = '#fff'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(...b1); ctx.lineTo(...tip); ctx.lineTo(...b2);
  ctx.lineWidth = 3; ctx.strokeStyle = '#2b1d0e'; ctx.lineJoin = 'round'; ctx.stroke();

  // typewriter text, right-aligned (RTL)
  let budget = shown;
  setFont(size);
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#2b1d0e';
  lines.forEach((line, i) => {
    if (budget <= 0) return;
    const chars = Array.from(line);
    ctx.fillText(chars.slice(0, Math.max(0, Math.floor(budget))).join(''), x + w - pad, y + pad + lh / 2 - 3 + i * lh);
    budget -= chars.length + 1;
  });

  if (showNext) {
    const nx = x + pad - 4, ny = y + h - 36, nw = 84, nh = 28;
    roundRect(nx, ny, nw, nh, 14); ctx.fillStyle = '#ff7a2e'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#2b1d0e'; ctx.stroke();
    text('הבא ◀', nx + nw / 2 - Math.abs(Math.sin(time * 6)) * 2, ny + nh / 2 + 1, 17, '#fff', null);
  }
}

function drawDialog() {
  if (!dialog) return;
  const shown = Math.min(dialog.chars.length, dialog.t * TYPE_CPS);
  drawBubble(dialog.text, shown, speakerGeo(dialog.who), dialogComplete());
}

function drawPlayer() {
  const P = ART.player;
  let f;
  if (player.kissing) f = ART.kissP;
  else if (player.punchT > 0) f = P.punch;
  else if (player.dizzy > 0 || player.loseT !== undefined || state === 'lose') f = P.dizzy;
  else if (!player.onGround) f = P.jump;
  else if (state === 'dodge' || state === 'title' || player.walking) f = (Math.floor(time / 0.12) % 2) ? P.runB : P.runA;
  else f = P.runA;
  if (player.invuln > 0 && player.dizzy <= 0 && Math.floor(time * 14) % 2 === 0) return;  // blink
  if (player.invuln > 0 && player.dizzy > 0 && Math.floor(time * 20) % 3 === 0) return;
  // shadow
  ctx.fillStyle = `rgba(0,0,0,${0.18 * player.alpha})`;
  const sh = Math.max(0.4, 1 - player.h / 250);
  ctx.beginPath(); ctx.ellipse(player.x, GROUND + 3, 38 * sh, 7 * sh, 0, 0, Math.PI * 2); ctx.fill();
  if (player.alpha <= 0) return;
  drawSprite(f, player.x, GROUND + 4 - player.h, f === ART.kissP ? ART.kpS : ART.pS,
             { sx: player.face < 0 ? -1 : 1, alpha: player.alpha });
}

function drawDrums() {
  const f = ART.drum, s = ART.rS;
  for (const d of drums) {
    ctx.save();
    ctx.globalAlpha = clamp(d.alpha, 0, 1);
    ctx.translate(d.x, d.y);
    ctx.rotate(d.rot);
    ctx.drawImage(f.canvas, -f.w * s / 2, -f.h * s / 2, f.w * s, f.h * s);
    ctx.restore();
  }
}

function drawGirl() {
  if (!girl.show || girl.alpha <= 0) return;
  if (girl.kissing) { drawSprite(ART.kissD, girl.x, GROUND + 4, ART.kdS); return; }
  const t = girl.t;
  const pop = t < 0.35 ? (t / 0.35) * 1.15 : 1 + 0.15 * Math.max(0, 1 - (t - 0.35) / 0.25);
  const cheer = ending.phase === 'ko' && t > 0.6 ? Math.abs(Math.sin(t * 5)) * 8 : 0;
  drawSprite(ART.girl.happy, girl.x, GROUND + 4 - cheer - girl.hop, ART.gS, { sx: pop, sy: pop, alpha: girl.alpha });
}

function drawTaxi() {
  if (!taxi) return;
  const moving = ending.phase === 'taxiIn' || (ending.phase === 'leave' && taxi.vx < 0);
  const bob = moving ? Math.abs(Math.sin(time * 22)) * 2.5 : 0;
  ctx.fillStyle = 'rgba(0,0,0,.2)';
  ctx.beginPath(); ctx.ellipse(taxi.x, GROUND + 4, 130, 11, 0, 0, Math.PI * 2); ctx.fill();
  drawSprite(ART.taxi, taxi.x, GROUND + 8 - bob, ART.tS);
}

function drawParticles() {
  for (const p of particles) {
    const a = clamp(p.life / p.max, 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    if (p.type === 'dust') {
      ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1.5 - a * 0.5), 0, Math.PI * 2); ctx.fill();
    } else if (p.type === 'puff') {
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    } else if (p.type === 'star') {
      ctx.translate(p.x, p.y); ctx.rotate(p.rot); starPath(0, 0, p.size, p.size * 0.45);
      ctx.fillStyle = '#ffd23a'; ctx.fill(); ctx.strokeStyle = '#7a4b00'; ctx.lineWidth = 2; ctx.stroke();
    } else if (p.type === 'spark') {
      ctx.fillStyle = '#ffe96b'; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    } else if (p.type === 'feather') {
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = Math.floor(p.seed || 0) % 2 ? '#d92b2b' : '#fff7ea';
      ctx.strokeStyle = '#333'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(0, 0, p.size, p.size * 0.35, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (p.type === 'heart') {
      heartPath(p.x, p.y, p.size);
      ctx.fillStyle = '#ff4f86'; ctx.fill(); ctx.strokeStyle = '#7a0f35'; ctx.lineWidth = 2; ctx.stroke();
    } else if (p.type === 'exhaust') {
      ctx.fillStyle = '#c9c9c9'; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    } else if (p.type === 'pow') {
      const age = p.max - p.life;
      const sc = age < 0.08 ? 0.5 + age / 0.08 * 0.8 : 1.3 - Math.min(0.3, (age - 0.08) * 1.5);
      ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(sc, sc);
      starPath(0, 0, 62, 36, 12); ctx.fillStyle = '#ffde2e'; ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = '#d62b12'; ctx.stroke();
      ctx.direction = 'ltr';
      ctx.font = `bold 30px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 6; ctx.strokeStyle = '#fff'; ctx.strokeText(p.text, 0, 2);
      ctx.fillStyle = '#d62b12'; ctx.fillText(p.text, 0, 2);
    }
    ctx.restore();
  }
}

function starPath(x, y, R, r, n = 5) {
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const rad = i % 2 ? r : R, a = -Math.PI / 2 + i * Math.PI / n;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
}

function drawHUD() {
  // hearts
  for (let i = 0; i < MAX_HEARTS; i++) {
    heartPath(36 + i * 44, 18, 34);
    ctx.fillStyle = i < player.hearts ? '#ff3b5c' : 'rgba(255,255,255,.35)';
    ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#5a0a1c'; ctx.stroke();
  }
  // round
  if (state !== 'win') text('סיבוב ' + round, W / 2 - 40, 36, 30, '#fff', '#1b2a3a', 6);
  drawRoosterHP();
}

// rooster HP bar, top right, with a small rooster icon (drains right-to-left)
function drawRoosterHP() {
  const bw = 230, bh = 22, bx = W - 86 - 52 - bw, by = 22;
  const frac = roosterHP / ROOSTER_HP;
  roundRect(bx - 8, by - 10, bw + 70, bh + 20, 16); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
  roundRect(bx, by, bw, bh, 11); ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fill();
  if (frac > 0) {
    const fw = Math.max(14, (bw - 6) * frac);
    roundRect(bx + bw - 3 - fw, by + 3, fw, bh - 6, 8);
    ctx.fillStyle = frac > 0.34 ? '#ff3b3b' : '#ff8a1e'; ctx.fill();
  }
  // segment ticks, one per HP
  ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1.5;
  for (let i = 1; i < ROOSTER_HP; i++) {
    const x = bx + 3 + (bw - 6) * i / ROOSTER_HP;
    ctx.beginPath(); ctx.moveTo(x, by + 4); ctx.lineTo(x, by + bh - 4); ctx.stroke();
  }
  roundRect(bx, by, bw, bh, 11); ctx.lineWidth = 3; ctx.strokeStyle = '#2b1d0e'; ctx.stroke();
  // icon
  const ic = ART.rooster.idle, k = 44 / ic.h;
  ctx.drawImage(ic.canvas, bx + bw + 8, by + bh / 2 - 22, ic.w * k, ic.h * k);
}

// big round touch buttons (jump bottom-left, punch bottom-right)
function drawPads() {
  for (const [name, pad] of Object.entries(PADS)) {
    const on = pad.enabled();
    const pressed = pad.pressT > 0;
    const sc = pressed ? 0.86 + 0.14 * (1 - pad.pressT / 0.15) : 1;
    const col = name === 'jump' ? '58,160,255' : '255,90,58';
    ctx.save();
    ctx.translate(pad.x, pad.y); ctx.scale(sc, sc);
    if (on && name === 'punch') {          // pulsing glow when a punch is available
      ctx.beginPath(); ctx.arc(0, 0, PAD_R + 6 + Math.sin(time * 10) * 4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${col},.30)`; ctx.fill();
    }
    ctx.beginPath(); ctx.arc(0, 0, PAD_R, 0, Math.PI * 2);
    ctx.fillStyle = on ? (pressed ? `rgba(${col},.65)` : `rgba(${col},.42)`) : 'rgba(90,90,90,.35)';
    ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = on ? 'rgba(255,255,255,.9)' : 'rgba(200,200,200,.5)'; ctx.stroke();
    ctx.globalAlpha = on ? 1 : 0.45;
    if (name === 'jump') drawJumpIcon(0, -12); else drawFistIcon(0, -12);
    text(pad.label, 0, 30, 20, on ? '#fff' : '#ddd', 'rgba(0,0,0,.55)', 4);
    ctx.restore();
  }
}

function drawJumpIcon(x, y) {
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const dy of [-8, 8]) {
    ctx.beginPath(); ctx.moveTo(x - 16, y + dy + 8); ctx.lineTo(x, y + dy - 8); ctx.lineTo(x + 16, y + dy + 8); ctx.stroke();
  }
  ctx.lineCap = 'butt';
}

function drawFistIcon(x, y) {
  ctx.fillStyle = '#ffd7b0'; ctx.strokeStyle = '#2b1d0e'; ctx.lineWidth = 3;
  roundRect(x - 18, y - 14, 36, 30, 9); ctx.fill(); ctx.stroke();               // hand
  ctx.beginPath();                                                              // finger lines
  for (const fx of [-9, 0, 9]) { ctx.moveTo(x + fx, y - 14); ctx.lineTo(x + fx, y - 2); }
  ctx.stroke();
  roundRect(x - 22, y - 2, 22, 13, 6); ctx.fill(); ctx.stroke();                // thumb
  ctx.fillStyle = '#fff';                                                       // impact lines
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + 24, y - 12); ctx.lineTo(x + 31, y - 17);
  ctx.moveTo(x + 25, y); ctx.lineTo(x + 34, y);
  ctx.moveTo(x + 24, y + 12); ctx.lineTo(x + 31, y + 17);
  ctx.stroke(); ctx.lineCap = 'butt';
}

function drawMute() {
  const b = MUTE_BTN, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  ctx.beginPath(); ctx.arc(cx, cy, b.w / 2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy - 5); ctx.lineTo(cx - 6, cy - 5); ctx.lineTo(cx + 2, cy - 12);
  ctx.lineTo(cx + 2, cy + 12); ctx.lineTo(cx - 6, cy + 5); ctx.lineTo(cx - 12, cy + 5);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
  if (Sound.muted) {
    ctx.beginPath(); ctx.moveTo(cx + 6, cy - 6); ctx.lineTo(cx + 14, cy + 6);
    ctx.moveTo(cx + 14, cy - 6); ctx.lineTo(cx + 6, cy + 6); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(cx + 3, cy, 6, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx + 3, cy, 11, -0.9, 0.9); ctx.stroke();
  }
  ctx.lineCap = 'butt';
}

function drawButton(b) {
  if (!b.ready()) return;
  const pulse = 1 + Math.sin(time * 5) * 0.03;
  ctx.save();
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2); ctx.scale(pulse, pulse);
  roundRect(-b.w / 2, -b.h / 2 + 5, b.w, b.h, 18); ctx.fillStyle = '#a3360f'; ctx.fill();
  roundRect(-b.w / 2, -b.h / 2, b.w, b.h, 18); ctx.fillStyle = '#ff7a2e'; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = '#2b1d0e'; ctx.stroke();
  text(b.label, 0, 1, 28, '#fff', '#2b1d0e', 5);
  ctx.restore();
}

function wrapLines(str, maxW, size) {
  setFont(size);
  const out = [];
  for (const para of str.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const t = line ? line + ' ' + word : word;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}

function render() {
  const dpr = canvas.width / W;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.direction = 'rtl';

  if (state === 'loading' || state === 'error') {
    ctx.fillStyle = '#1b2a3a'; ctx.fillRect(0, 0, W, H);
    if (state === 'loading') text('טוען...', W / 2, H / 2, 40);
    else {
      text('אופס, משהו השתבש', W / 2, H / 2 - 40, 38, '#ffd23a');
      wrapLines(errorText, 820, 22).forEach((l, i) => text(l, W / 2, H / 2 + 10 + i * 32, 22));
    }
    return;
  }

  ctx.save();
  if (shake.t > 0) {
    const m = shake.mag * (shake.t / shake.dur);
    ctx.translate(rand(-m, m), rand(-m, m));
  }
  drawBackground();
  drawCage();
  drawRooster();
  drawGirl();
  drawPlayer();
  drawTaxi();
  drawDrums();
  if (state !== 'final') drawParticles();
  ctx.restore();

  if (state === 'title') {
    ctx.fillStyle = 'rgba(10,20,40,.45)'; ctx.fillRect(0, 0, W, H);
    const bob = Math.sin(time * 2.5) * 6;
    text('הצל את דיאנה!', W / 2, 170 + bob, 78, '#ffd23a', '#5a1c00', 12);
    ctx.globalAlpha = 0.65 + Math.sin(time * 5) * 0.35;
    text('גע במסך כדי להתחיל', W / 2, 290, 36, '#fff', '#1b2a3a', 7);
    ctx.globalAlpha = 1;
    text('קפוץ: כפתור שמאלי / רווח  •  הרבץ: כפתור ימני / F', W / 2, 350, 22, '#e6f2ff', '#1b2a3a', 5);
  }

  if ((state === 'dodge' || state === 'tired' || state === 'recover' || state === 'win') && !taxi) drawHUD();

  if (state === 'dodge' && stateT < 1.8) {
    ctx.globalAlpha = clamp((1.8 - stateT) * 2, 0, 1);
    const s = 1 + Math.max(0, 0.3 - stateT) * 1.5;
    ctx.save(); ctx.translate(W / 2 - 40, 150); ctx.scale(s, s);
    text('סיבוב ' + round, 0, 0, 64, '#ffd23a', '#5a1c00', 11);
    ctx.restore();
    if (round === 1) text('קפוץ מעל השוקיים!', W / 2 - 40, 215, 34, '#fff', '#1b2a3a', 7);
    ctx.globalAlpha = 1;
  }

  if (state === 'tired') {
    drawBubble('אני... מותש...', stateT * TYPE_CPS, speakerGeo('roosterTired'), false);
    // thin bar over the rooster: remaining tired time
    const frac = clamp(1 - stateT / TIRED_TIME, 0, 1), bw = 120, bx = rooster.x + 5 - bw / 2, by = GROUND - 262;
    roundRect(bx - 2, by - 2, bw + 4, 10, 5); ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill();
    if (frac > 0) { roundRect(bx + bw * (1 - frac), by, bw * frac, 6, 3); ctx.fillStyle = frac > 0.3 ? '#ffd23a' : '#ff7a3a'; ctx.fill(); }
  }

  if (state === 'recover') drawBubble('חזרתי!', stateT * TYPE_CPS * 1.5, speakerGeo('roosterTired'), false);

  drawDialog();

  if (padsVisible()) drawPads();

  if (state === 'final') {
    const a = clamp(stateT * 1.5, 0, 1);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, `rgba(255,190,215,${0.82 * a})`); g.addColorStop(1, `rgba(255,120,170,${0.82 * a})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    drawParticles();
    ctx.globalAlpha = a;
    const sc = 0.85 + 0.15 * Math.min(1, stateT * 2) + Math.sin(time * 2.2) * 0.015;
    ctx.save(); ctx.translate(W / 2, 200); ctx.scale(sc, sc);
    setFont(58);
    const fs = Math.min(58, Math.floor(58 * 880 / ctx.measureText(FINAL_MESSAGE).width));
    const lines = wrapLines(FINAL_MESSAGE, 900, fs);
    lines.forEach((l, i) => {
      const yy = (i - (lines.length - 1) / 2) * fs * 1.25;
      ctx.save(); ctx.shadowColor = 'rgba(122,15,53,.35)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 4;
      text(l, 0, yy, fs, '#fff', null);
      ctx.restore();
      text(l, 0, yy, fs, '#fff', '#c2185b', 3);
    });
    ctx.restore();
    ctx.globalAlpha = 1;
    for (const b of buttons) drawButton(b);
  }

  if (state === 'lose') {
    ctx.fillStyle = `rgba(10,15,30,${Math.min(0.6, stateT * 1.5)})`; ctx.fillRect(0, 0, W, H);
    roundRect(W / 2 - 250, 90, 500, 330, 28);
    ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.fill(); ctx.lineWidth = 5; ctx.strokeStyle = '#2b1d0e'; ctx.stroke();
    text('נסה שוב', W / 2 + 60, 150, 56, '#ff3b5c', '#2b1d0e', 8);
    text('דיאנה עדיין בכלוב...', W / 2 + 60, 215, 26, '#2b1d0e', null);
    text('קפוץ מעל שוקיים נמוכות,', W / 2 + 60, 260, 20, '#555', null);
    text('ואל תקפוץ כשהן גבוהות!', W / 2 + 60, 288, 20, '#555', null);
    drawSprite(ART.girl.scared, W / 2 - 160, 310, ART.gS * 0.95);
    for (const b of buttons) drawButton(b);
  }

  drawMute();
}

// ============================================================================
//  Layout / letterboxing
// ============================================================================

function resize() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const s = Math.min(vw / W, vh / H);
  const cw = Math.floor(W * s), ch = Math.floor(H * s);
  canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
  canvas.style.left = Math.floor((vw - cw) / 2) + 'px';
  canvas.style.top = Math.floor((vh - ch) / 2) + 'px';
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
  const touch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  rotateBanner.classList.toggle('show', touch && vh > vw);
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
resize();

// ============================================================================
//  Main loop
// ============================================================================

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (state !== 'loading' && state !== 'error') update(dt);
  render();
  requestAnimationFrame(frame);
}

resetWorld();
initScenery();
requestAnimationFrame(frame);

loadArt().then(() => {
  setState('title');
}).catch(err => {
  console.error(err);
  state = 'error';
  errorText = (location.protocol === 'file:')
    ? 'יש לפתוח את המשחק דרך שרת מקומי (python -m http.server) ולא ישירות מהקובץ.'
    : String(err && err.message || err);
});

// small hook for automated testing / debugging
window.GAME = {
  get state() { return state; }, get player() { return player; }, get drums() { return drums; },
  get dodgeT() { return dodgeT; }, set dodgeT(v) { dodgeT = v; }, get roosterHP() { return roosterHP; }, get round() { return round; },
  get stateT() { return stateT; }, PADS, get dialog() { return dialog; }, get ending() { return ending; },
  get taxi() { return taxi; }, advanceDialog,
  get buttons() { return buttons; }, ART,
};
