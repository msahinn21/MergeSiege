/* ============================================================================
   MERGE SIEGE  —  tower-defense × merge × plinko
   Single-canvas vanilla JS. Internal resolution 480×720 (portrait).

   Coordinate system: origin top-left. x → right, y → down.
   Castle sits at the TOP (small y). Gate at the BOTTOM (large y).
   Enemies climb UP (−y) from the gate toward the castle.
   Cannonballs fall DOWN (+y) from the cannon through the pin board. The player
   aims the cannon: hold anywhere off a pin, slide left/right, release to drop.
   ========================================================================== */

(() => {
  "use strict";

  // ---- Canvas -------------------------------------------------------------
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;   // 480
  const H = canvas.height;  // 720

  // ---- Layout constants ---------------------------------------------------
  const COLS = 5, ROWS = 8, CELL = 72;
  const BOARD_W = COLS * CELL;                 // 360
  const BOARD_X0 = (W - BOARD_W) / 2;          // 60
  const BOARD_X1 = BOARD_X0 + BOARD_W;         // 420
  const BOARD_Y0 = 96;
  const BOARD_H = ROWS * CELL;                 // 576
  const BOARD_Y1 = BOARD_Y0 + BOARD_H;         // 672
  const CASTLE_Y = 66;                         // enemies reaching here hit the castle
  const CANNON_Y = 82;
  const PIN_R = 24;
  const BALL_R = 8;

  // rows 0-2 = wall band (sur), 3-4 = middle (orta), 5-7 = deep band (derin)
  function bandOfRow(r) { return r <= 2 ? "wall" : r <= 4 ? "mid" : "deep"; }

  // ---- Pin tiers (multiplicative charge) ----------------------------------
  const TIERS = [
    { mult: 3,  color: "#4bc0ff" }, // t1
    { mult: 5,  color: "#5ce87a" }, // t2
    { mult: 8,  color: "#ffd24a" }, // t3
    { mult: 13, color: "#ff9f38" }, // t4
    { mult: 21, color: "#ff5d73" }, // t5
    { mult: 34, color: "#c58bff" }, // t6
  ];
  const MAX_TIER = TIERS.length;
  const tierMult = (t) => TIERS[t - 1].mult;
  const tierColor = (t) => TIERS[t - 1].color;

  const TOTAL_WAVES = 5;
  const BASE_CAP = 100;
  const BASE_CD = 0.72;
  const GNAW_TIME = 4.5; // seconds of enemy contact to knock a pin down one tier

  // ---- Utilities ----------------------------------------------------------
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

  function cellCenter(col, row) {
    return { x: BOARD_X0 + col * CELL + CELL / 2, y: BOARD_Y0 + row * CELL + CELL / 2 };
  }
  function cellAt(x, y) {
    if (x < BOARD_X0 || x >= BOARD_X1 || y < BOARD_Y0 || y >= BOARD_Y1) return null;
    const col = Math.floor((x - BOARD_X0) / CELL);
    const row = Math.floor((y - BOARD_Y0) / CELL);
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return null;
    return { col, row };
  }

  // ---- Game state ---------------------------------------------------------
  const G = {
    mode: "menu", // menu | aiming | playing | draft | placing | win | gameover
    wave: 1,
    board: [],            // board[row][col] = null | {tier, gnaw}
    balls: [],
    enemies: [],
    fx: [],               // transient visual effects
    golds: [],            // floating gold coins
    castle: { hp: 120, max: 120 },
    gold: 0,
    kills: 0,
    // cannon — the player picks its x once per wave (mode "aiming"): slide
    // left/right, release to lock. It then auto-fires from there all wave.
    cannon: { x: W / 2, timer: BASE_CD },
    aim: { active: false, touched: false },
    // runes / passives
    runes: { rapid: 0, heavy: false, bigBoom: false },
    // wave spawn control
    spawn: { count: 0, done: 0, timer: 0, interval: 1.4 },
    // interaction
    selected: null,       // {col,row} while playing
    pointerDownPin: null,
    // draft / placement
    draft: null,          // {cards:[...], rerollCost}
    pending: null,        // {tier} while placing
    banner: "",
    ui: { cards: [], reroll: null },
    shake: 0,
    hitStop: 0,
    t: 0,
  };
  window.MSGame = G;

  // ---- Audio (self-contained WebAudio synth; no external assets) -----------
  let actx = null, muted = false;
  function audio() {
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; } }
    if (actx && actx.state === "suspended") actx.resume();
    return actx;
  }
  function blip(freq, dur, type = "sine", vol = 0.2, slideTo = null) {
    const ac = audio(); if (!ac || muted) return;
    const t = ac.currentTime;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  function noiseBurst(dur, vol, cutoff = 1200) {
    const ac = audio(); if (!ac || muted) return;
    const t = ac.currentTime;
    const n = ac.createBufferSource();
    const buf = ac.createBuffer(1, Math.max(1, Math.floor(ac.sampleRate * dur)), ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    n.buffer = buf;
    const g = ac.createGain(), f = ac.createBiquadFilter();
    f.type = "lowpass"; f.frequency.setValueAtTime(cutoff, t);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(f).connect(g).connect(ac.destination); n.start(t); n.stop(t + dur + 0.02);
  }
  const SFX = {
    fire: () => blip(230, 0.06, "square", 0.08, 150),
    ding: (tier) => blip(420 + tier * 110, 0.05, "triangle", 0.07),
    boom: (charge) => { const v = clamp(0.08 + charge / 500, 0.08, 0.32); noiseBurst(0.16 + clamp(charge / 400, 0, 0.22), v, 900); blip(120, 0.16, "sawtooth", v * 0.7, 45); },
    merge: () => blip(480, 0.09, "sine", 0.12, 940),
    kill: () => blip(320, 0.07, "square", 0.08, 520),
    place: () => blip(360, 0.05, "sine", 0.1, 300),
    win: () => { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => blip(f, 0.16, "triangle", 0.14), i * 110)); },
    lose: () => blip(200, 0.5, "sawtooth", 0.16, 60),
  };

  // ---- Derived rune values ------------------------------------------------
  const effCap = () => BASE_CAP * (G.runes.heavy ? 1.25 : 1);
  const gravityNow = () => 900 * (G.runes.heavy ? 0.82 : 1);
  const fireCooldown = () => Math.max(0.42, BASE_CD * Math.pow(0.82, G.runes.rapid));
  const boomScale = () => (G.runes.bigBoom ? 1.3 : 1);

  // ---- Board helpers ------------------------------------------------------
  function emptyBoard() {
    const b = [];
    for (let r = 0; r < ROWS; r++) { b.push(new Array(COLS).fill(null)); }
    return b;
  }
  function pinAt(x, y) {
    const c = cellAt(x, y);
    if (!c) return null;
    const p = G.board[c.row][c.col];
    return p ? { col: c.col, row: c.row, pin: p } : null;
  }
  function anyEmptyCell() {
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (!G.board[r][c]) return true;
    return false;
  }
  function anyPinOfTier(t) {
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = G.board[r][c]; if (p && p.tier === t) return true;
    }
    return false;
  }
  function placePin(col, row, tier) { G.board[row][col] = { tier, gnaw: 0 }; }
  function upgradeCell(col, row) {
    const p = G.board[row][col];
    if (!p) return;
    p.tier = Math.min(p.tier + 1, MAX_TIER);
    p.gnaw = 0;
    p.pop = 0.3; // brief scale-pop on the resulting pin
    const c = cellCenter(col, row);
    addFx({ type: "merge", x: c.x, y: c.y, life: 0.45, color: tierColor(p.tier) });
    for (let k = 0; k < 7; k++) {
      const a = rand(0, Math.PI * 2), sp = rand(50, 130);
      addFx({ type: "shard", x: c.x, y: c.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
              life: rand(0.25, 0.45), color: tierColor(p.tier), r: rand(2, 3.5) });
    }
    SFX.merge();
  }
  function mergeCells(from, to) {
    upgradeCell(to.col, to.row);
    G.board[from.row][from.col] = null;
    const c = cellCenter(from.col, from.row);
    addFx({ type: "ring", x: c.x, y: c.y, life: 0.3, r0: PIN_R, r1: 4, color: "#ffffff" });
  }

  // ---- FX -----------------------------------------------------------------
  function addFx(f) { G.fx.push(f); }

  // ---- Reset / start ------------------------------------------------------
  function resetGame() {
    G.board = emptyBoard();
    G.balls = []; G.enemies = []; G.fx = []; G.golds = [];
    G.castle.hp = G.castle.max = 120;
    G.gold = 0; G.kills = 0; G.wave = 1;
    G.cannon = { x: W / 2, timer: fireCooldown() };
    G.aim = { active: false, touched: false };
    G.runes = { rapid: 0, heavy: false, bigBoom: false };
    G.selected = null; G.pointerDownPin = null;
    G.draft = null; G.pending = null; G.banner = "";
    seedStartingPins();
  }

  // Spread starting pins across upper/mid/deep so balls charge before meeting
  // shallow enemies, and so the player has same-tier pairs to merge.
  function seedStartingPins() {
    // central diamond: balls funnel from the top-center and charge down through it
    placePin(2, 2, 1);                       // wall band (top-center)
    placePin(1, 3, 1); placePin(3, 3, 1);    // upper-mid flanks
    placePin(2, 4, 1);                        // middle center
    placePin(1, 5, 1); placePin(3, 5, 1);    // lower-mid flanks
    placePin(2, 6, 1);                        // deep band center
  }

  function startGame() { resetGame(); beginWave(1); }

  // Every wave opens with the aim phase: the board is frozen (no enemies, no
  // balls) while the player slides the cannon to the column they want. Releasing
  // locks it and starts the wave — see lockAim().
  function beginWave(n) {
    G.wave = n;
    G.mode = "aiming";
    G.balls = [];
    G.enemies = [];
    G.selected = null;
    G.aim = { active: false, touched: false };
    G.spawn.count = 3 + Math.round(n * 1.7);
    G.spawn.done = 0;
    G.spawn.interval = Math.max(0.75, 1.5 - n * 0.06);
    G.spawn.timer = 0.6;
    G.cannon.timer = fireCooldown();
    G.banner = "";
  }

  // Freeze the cannon where the player left it and run the wave. The spot holds
  // until the next wave's aim phase — no re-aiming mid-wave, by design.
  function lockAim() {
    G.mode = "playing";
    G.aim.active = false;
    G.cannon.timer = 0.2;  // first shot lands right after the lock, not a full CD later
    addFx({ type: "ring", x: G.cannon.x, y: CANNON_Y + 16, life: 0.35, r0: 4, r1: 30, color: "#7cc8ff" });
    SFX.place();
  }

  function spawnEnemy() {
    const wave = G.wave;
    const hp = Math.round(9 * Math.pow(1.22, wave - 1)) + wave;
    // enemies pour from a single central gate, then fan out a little as they climb
    const x = clamp(W / 2 + rand(-70, 70), BOARD_X0 + 18, BOARD_X1 - 18);
    G.enemies.push({
      x, y: BOARD_Y1 + 34, r: 15,
      hp, maxHp: hp,
      speed: 12 + wave * 1.4 + rand(-1.5, 1.5),
      power: 6, bounty: 3 + wave,
      wob: rand(0, Math.PI * 2),
    });
  }

  // Entry x is exactly the column the player locked — no random deviation, or
  // the choice wouldn't read as a choice. The small vx jitter is what keeps a
  // locked cannon from firing the same path forever: it breaks the symmetry of
  // a ball landing dead-centre on a pin, and the plinko amplifies it into a fan.
  function dropBall(x) {
    const bx = clamp(x, BOARD_X0 + BALL_R, BOARD_X1 - BALL_R);
    G.balls.push({
      x: bx,
      y: CANNON_Y + 16,
      vx: rand(-9, 9), vy: 70,
      charge: 1, hit: new Set(), age: 0,
    });
    addFx({ type: "muzzle", x: bx, y: CANNON_Y + 6, life: 0.16 });
    SFX.fire();
  }

  const setAimX = (x) => { G.cannon.x = clamp(x, BOARD_X0 + BALL_R, BOARD_X1 - BALL_R); };
  const aimCol = () => clamp(Math.floor((G.cannon.x - BOARD_X0) / CELL), 0, COLS - 1);

  // ---- Explosion ----------------------------------------------------------
  function explode(x, y, charge) {
    const eff = charge > 1 ? charge : charge * 0.5;
    const radius = (32 + 9 * Math.log2(clamp(charge, 2, 220))) * boomScale();
    addFx({ type: "boom", x, y, life: 0.5, r1: radius, charge });
    addFx({ type: "flash", x, y, life: 0.12, r1: radius * 0.7 });
    // shrapnel
    const nShards = Math.round(clamp(4 + charge / 6, 5, 16));
    for (let k = 0; k < nShards; k++) {
      const a = rand(0, Math.PI * 2), sp = rand(60, 60 + radius * 3);
      addFx({ type: "shard", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30,
              life: rand(0.35, 0.65), color: k % 2 ? "#ffd24a" : "#ff8a3a", r: rand(2, 4) });
    }
    // impact feel + sound, scaled by charge
    if (charge > 6) G.hitStop = Math.max(G.hitStop, clamp(0.02 + charge / 1100, 0, 0.11));
    if (charge > 8) G.shake = Math.max(G.shake, clamp(charge / 120, 0.2, 0.9));
    if (charge > 2) SFX.boom(charge);

    for (const e of G.enemies) {
      const d = dist(x, y, e.x, e.y);
      if (d <= radius + e.r) {
        const dmg = eff * (1 - 0.35 * clamp(d / radius, 0, 1));
        e.hp -= dmg;
      }
    }
    // resolve kills
    for (let i = G.enemies.length - 1; i >= 0; i--) {
      const e = G.enemies[i];
      if (e.hp <= 0) {
        G.gold += e.bounty; G.kills++;
        spawnGold(e.x, e.y, e.bounty);
        addFx({ type: "ring", x: e.x, y: e.y, life: 0.3, r0: 2, r1: e.r + 8, color: "#ffd24a" });
        for (let k = 0; k < 5; k++) {
          const a = rand(0, Math.PI * 2), sp = rand(40, 120);
          addFx({ type: "shard", x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
                  life: rand(0.25, 0.45), color: "#ff5d73", r: rand(2, 3) });
        }
        SFX.kill();
        G.enemies.splice(i, 1);
      }
    }
  }

  function spawnGold(x, y, amount) {
    G.golds.push({ x, y, vy: -40, life: 0.9, amount });
  }

  // ---- Update -------------------------------------------------------------
  function update(dt) {
    G.t += dt;
    // hit-stop: briefly slow the whole sim for impact (decrement by real dt first)
    if (G.hitStop > 0) { G.hitStop = Math.max(0, G.hitStop - dt); dt *= 0.12; }
    if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 3);

    // FX aging (always)
    for (let i = G.fx.length - 1; i >= 0; i--) {
      G.fx[i].life -= dt;
      if (G.fx[i].life <= 0) G.fx.splice(i, 1);
    }
    for (let i = G.golds.length - 1; i >= 0; i--) {
      const g = G.golds[i]; g.y += g.vy * dt; g.vy += 30 * dt; g.life -= dt;
      if (g.life <= 0) G.golds.splice(i, 1);
    }
    // shard particles
    for (let i = G.fx.length - 1; i >= 0; i--) {
      const f = G.fx[i];
      if (f.type === "shard") { f.x += f.vx * dt; f.y += f.vy * dt; f.vy += 240 * dt; f.vx *= 0.94; }
    }
    // cosmetic merge-pop decay
    if (G.board.length) for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = G.board[r][c]; if (p && p.pop > 0) p.pop = Math.max(0, p.pop - dt * 2.2);
    }

    if (G.mode !== "playing") return;

    // ---- Cannon: locked at the spot the player chose, auto-firing ----
    // The drop column is the wave's one big commitment; the cooldown owns the
    // rhythm from there. (Only reachable in "playing" — the aim phase returns
    // above, so the cannon never ticks while the player is still choosing.)
    G.cannon.timer -= dt;
    if (G.cannon.timer <= 0) { dropBall(G.cannon.x); G.cannon.timer = fireCooldown(); }

    // ---- Balls ----
    const cap = effCap();
    for (let i = G.balls.length - 1; i >= 0; i--) {
      const b = G.balls[i];
      b.age += dt;
      b.vy += gravityNow() * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      // side walls
      if (b.x < BOARD_X0 + BALL_R) { b.x = BOARD_X0 + BALL_R; b.vx = Math.abs(b.vx) * 0.6; }
      if (b.x > BOARD_X1 - BALL_R) { b.x = BOARD_X1 - BALL_R; b.vx = -Math.abs(b.vx) * 0.6; }

      // pin collisions (each pin once per ball)
      let exploded = false;
      for (let r = 0; r < ROWS && !exploded; r++) {
        for (let c = 0; c < COLS; c++) {
          const p = G.board[r][c];
          if (!p) continue;
          const key = r * COLS + c;
          if (b.hit.has(key)) continue;
          const cc = cellCenter(c, r);
          const d = dist(b.x, b.y, cc.x, cc.y);
          if (d < BALL_R + PIN_R) {
            b.charge *= tierMult(p.tier);
            b.hit.add(key);
            // deflect (plinko)
            let nx = (b.x - cc.x) / (d || 1), ny = (b.y - cc.y) / (d || 1);
            const vdot = b.vx * nx + b.vy * ny;
            b.vx = (b.vx - 2 * vdot * nx) * 0.55 + rand(-15, 15);
            b.vy = (b.vy - 2 * vdot * ny) * 0.55;
            if (b.vy < 60) b.vy = 60; // keep falling
            b.x = cc.x + nx * (BALL_R + PIN_R + 0.5);
            b.y = cc.y + ny * (BALL_R + PIN_R + 0.5);
            addFx({ type: "spark", x: cc.x, y: cc.y, life: 0.2, color: tierColor(p.tier) });
            SFX.ding(p.tier);
            if (b.charge >= cap) { // OVERLOAD
              explode(b.x, b.y, b.charge);
              G.balls.splice(i, 1);
              exploded = true;
            }
            break;
          }
        }
      }
      if (exploded) continue;

      // enemy contact
      for (const e of G.enemies) {
        if (dist(b.x, b.y, e.x, e.y) < BALL_R + e.r + 2) {
          explode(b.x, b.y, b.charge);
          G.balls.splice(i, 1);
          exploded = true;
          break;
        }
      }
      if (exploded) continue;

      // reached the front line without hitting anyone -> ground burst at the gate.
      // (uncharged balls still hit the incoming crowd, at "half charge" per the design.)
      if (b.y > BOARD_Y1 + 22) { explode(b.x, BOARD_Y1 + 22, b.charge); G.balls.splice(i, 1); }
    }

    // ---- Enemy spawning ----
    if (G.spawn.done < G.spawn.count) {
      G.spawn.timer -= dt;
      if (G.spawn.timer <= 0) { spawnEnemy(); G.spawn.done++; G.spawn.timer = G.spawn.interval; }
    }

    // ---- Enemies: climb + hit castle (mark gnawed pins for later) ----
    const gnawSet = new Set();
    for (let i = G.enemies.length - 1; i >= 0; i--) {
      const e = G.enemies[i];
      e.wob += dt * 4;
      e.y -= e.speed * dt;
      e.x += Math.sin(e.wob) * 6 * dt;
      e.x = clamp(e.x, BOARD_X0 + e.r, BOARD_X1 - e.r);

      // mark the pin it overlaps (resolved once, after the loop, so a crowd on
      // one pin doesn't chew it N× faster)
      const gc = cellAt(e.x, e.y);
      if (gc && G.board[gc.row][gc.col]) gnawSet.add(gc.row * COLS + gc.col);

      // reached castle
      if (e.y <= CASTLE_Y) {
        G.castle.hp -= e.power;
        G.shake = 1;
        addFx({ type: "ring", x: e.x, y: CASTLE_Y, life: 0.3, r0: 2, r1: 22, color: "#ff5d73" });
        G.enemies.splice(i, 1);
        if (G.castle.hp <= 0) { G.castle.hp = 0; G.mode = "gameover"; SFX.lose(); return; }
      }
    }

    // ---- Resolve gnaw: overlapped pins wear down, others recover ----
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = G.board[r][c];
      if (!p) continue;
      if (gnawSet.has(r * COLS + c)) {
        p.gnaw += dt;
        if (p.gnaw >= GNAW_TIME) {
          p.tier -= 1; p.gnaw = 0;
          const cc = cellCenter(c, r);
          addFx({ type: "spark", x: cc.x, y: cc.y, life: 0.25, color: "#ff5d73" });
          if (p.tier < 1) {
            G.board[r][c] = null;
            if (G.selected && G.selected.col === c && G.selected.row === r) G.selected = null;
          }
        }
      } else if (p.gnaw > 0) {
        p.gnaw = Math.max(0, p.gnaw - dt * 0.5); // recover from brief contact
      }
    }

    // ---- Wave clear ----
    if (G.spawn.done >= G.spawn.count && G.enemies.length === 0) {
      endWave();
    }
  }

  function endWave() {
    if (G.wave >= TOTAL_WAVES) { G.mode = "win"; SFX.win(); return; }
    G.balls = [];
    G.selected = null;
    openDraft();
  }

  // ---- Draft --------------------------------------------------------------
  function makePinCard() {
    const wave = G.wave;
    const roll = Math.random();
    let tier = 1;
    if (roll > 0.95 - wave * 0.02) tier = 3;
    else if (roll > 0.72 - wave * 0.03) tier = 2;
    tier = Math.min(tier, MAX_TIER);
    return { type: "pin", tier, label: "PIN  T" + tier, desc: "×" + tierMult(tier) + " multiplier pin", color: tierColor(tier) };
  }
  function makeRuneCard() {
    const pool = [];
    if (G.runes.rapid < 4) pool.push({ type: "rune", key: "rapid", label: "RÜN: Rapid Fire", desc: "Cannon cooldown −18%", color: "#c58bff" });
    if (!G.runes.heavy) pool.push({ type: "rune", key: "heavy", label: "RÜN: Heavy Ball", desc: "Capacity ×1.25, ball slower", color: "#c58bff" });
    if (!G.runes.bigBoom) pool.push({ type: "rune", key: "bigBoom", label: "RÜN: Big Boom", desc: "Explosion radius +30%", color: "#c58bff" });
    if (!pool.length) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  function makeRepairCard() {
    return { type: "repair", label: "ZEMİN: Repair", desc: "+30 castle HP", color: "#5ce87a" };
  }
  function makeCard() {
    const r = Math.random();
    if (r < 0.55) return makePinCard();
    if (r < 0.82) return makeRuneCard() || makePinCard();
    return makeRepairCard();
  }
  function openDraft() {
    const cards = [makeCard(), makeCard(), makeCard()];
    if (!cards.some((c) => c.type === "pin")) cards[0] = makePinCard();
    G.draft = { cards, rerollCost: 5 };
    G.mode = "draft";
    G.banner = "";
    layoutDraft();
  }
  function layoutDraft() {
    const cardW = 132, cardH = 186, gap = 11;
    const total = 3 * cardW + 2 * gap;
    const x0 = (W - total) / 2;
    const y = 250;
    G.ui.cards = G.draft.cards.map((card, i) => ({ x: x0 + i * (cardW + gap), y, w: cardW, h: cardH, card }));
    G.ui.reroll = { x: (W - 200) / 2, y: y + cardH + 22, w: 200, h: 46 };
  }
  function chooseCard(card) {
    if (card.type === "pin") {
      G.pending = { tier: card.tier };
      G.mode = "placing";
      G.draft = null;
      const legal = anyEmptyCell() || anyPinOfTier(card.tier);
      G.banner = legal
        ? "Yerleştir: boş hücre = koy, aynı tier = merge"
        : "Yer yok — dokun ve devam et (kart eritildi)";
    } else if (card.type === "rune") {
      if (card.key === "rapid") G.runes.rapid++;
      else if (card.key === "heavy") G.runes.heavy = true;
      else if (card.key === "bigBoom") G.runes.bigBoom = true;
      G.draft = null;
      beginWave(G.wave + 1);
    } else if (card.type === "repair") {
      G.castle.hp = Math.min(G.castle.max, G.castle.hp + 30);
      G.draft = null;
      beginWave(G.wave + 1);
    }
  }
  function rerollDraft() {
    if (G.gold < G.draft.rerollCost) return;
    G.gold -= G.draft.rerollCost;
    const cards = [makeCard(), makeCard(), makeCard()];
    if (!cards.some((c) => c.type === "pin")) cards[0] = makePinCard();
    G.draft.cards = cards;
    G.draft.rerollCost += 3;
    layoutDraft();
  }

  // ---- Placement resolution ----------------------------------------------
  function resolvePlacement(x, y) {
    const legal = anyEmptyCell() || anyPinOfTier(G.pending.tier);
    if (!legal) { finishPlacement(); return; }
    const c = cellAt(x, y);
    if (!c) return; // must tap the board
    const p = G.board[c.row][c.col];
    if (!p) { placePin(c.col, c.row, G.pending.tier); G.board[c.row][c.col].pop = 0.3; SFX.place(); finishPlacement(); }
    else if (p.tier === G.pending.tier) { upgradeCell(c.col, c.row); finishPlacement(); }
    else { G.banner = "Aynı tier gerekli veya boş hücre seç"; } // invalid, keep placing
  }
  function finishPlacement() {
    G.pending = null;
    G.banner = "";
    beginWave(G.wave + 1);
  }

  // ---- Merge during a wave ------------------------------------------------
  function handlePlayClick(from, up) {
    // drag: down on a pin, release on a different same-tier pin -> merge
    if (from && up && !(from.col === up.col && from.row === up.row)) {
      const pf = G.board[from.row][from.col], pu = G.board[up.row][up.col];
      if (pf && pu && pf.tier === pu.tier) { mergeCells(from, up); G.selected = null; return; }
    }
    // tap logic
    if (up) {
      const pu = G.board[up.row][up.col];
      if (!pu) { G.selected = null; return; }
      if (G.selected && G.selected.col === up.col && G.selected.row === up.row) { G.selected = null; return; }
      if (G.selected) {
        const ps = G.board[G.selected.row][G.selected.col];
        if (ps && ps.tier === pu.tier) { mergeCells(G.selected, up); G.selected = null; return; }
      }
      G.selected = { col: up.col, row: up.row };
    } else {
      G.selected = null;
    }
  }

  // ---- Input --------------------------------------------------------------
  function toLogical(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (clientX - r.left) * (W / r.width),
      y: (clientY - r.top) * (H / r.height),
    };
  }
  // During the aim phase the whole canvas is the aim surface — there is nothing
  // else to press, so pins keep their merge gesture untouched during the wave.
  function onDown(x, y) {
    if (G.mode === "aiming") { G.aim.active = true; G.aim.touched = true; setAimX(x); return; }
    if (G.mode !== "playing") return;
    const hit = pinAt(x, y);
    G.pointerDownPin = hit ? { col: hit.col, row: hit.row } : null;
  }
  function onMove(x) {
    if (G.mode === "aiming" && G.aim.active) setAimX(x);
  }
  function onUp(x, y) {
    audio(); // unlock/resume audio on first gesture (e.g. the start tap)
    switch (G.mode) {
      case "menu": startGame(); break;
      case "win": case "gameover": G.mode = "menu"; break;
      case "draft": handleDraftClick(x, y); break;
      case "placing": resolvePlacement(x, y); break;
      // Only a release that began on the canvas locks the aim; a stray mouseup
      // (e.g. the button-up of the click that opened this phase) must not.
      case "aiming": if (G.aim.active) { setAimX(x); lockAim(); } break;
      case "playing": {
        const hit = pinAt(x, y);
        const up = hit ? { col: hit.col, row: hit.row } : null;
        handlePlayClick(G.pointerDownPin, up);
        G.pointerDownPin = null;
        break;
      }
    }
  }
  function handleDraftClick(x, y) {
    for (const c of G.ui.cards) {
      if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) { chooseCard(c.card); return; }
    }
    const rb = G.ui.reroll;
    if (rb && x >= rb.x && x <= rb.x + rb.w && y >= rb.y && y <= rb.y + rb.h) { rerollDraft(); }
  }

  canvas.addEventListener("mousedown", (e) => { const p = toLogical(e.clientX, e.clientY); onDown(p.x, p.y); });
  canvas.addEventListener("mousemove", (e) => { const p = toLogical(e.clientX, e.clientY); onMove(p.x); });
  canvas.addEventListener("mouseup", (e) => { const p = toLogical(e.clientX, e.clientY); onUp(p.x, p.y); });
  // Dragging off the canvas mid-aim still locks, so the gesture isn't swallowed.
  // Guarded, or every stray mouse-out would run the pin-tap logic.
  canvas.addEventListener("mouseleave", (e) => {
    if (!G.aim.active) return;
    const p = toLogical(e.clientX, e.clientY); onUp(p.x, p.y);
  });
  canvas.addEventListener("touchstart", (e) => {
    e.preventDefault(); const t = e.changedTouches[0]; const p = toLogical(t.clientX, t.clientY); onDown(p.x, p.y);
  }, { passive: false });
  canvas.addEventListener("touchmove", (e) => {
    e.preventDefault(); const t = e.changedTouches[0]; const p = toLogical(t.clientX, t.clientY); onMove(p.x);
  }, { passive: false });
  canvas.addEventListener("touchend", (e) => {
    e.preventDefault(); const t = e.changedTouches[0]; const p = toLogical(t.clientX, t.clientY); onUp(p.x, p.y);
  }, { passive: false });
  canvas.addEventListener("touchcancel", () => { G.aim.active = false; });

  // keyboard: start on space/enter, fullscreen on 'f'
  window.addEventListener("keydown", (e) => {
    audio(); // unlock/resume audio on first gesture
    if (e.code === "KeyF") { toggleFullscreen(); }
    else if (e.code === "KeyM") { muted = !muted; }
    else if (G.mode === "aiming" && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
      // keyboard nudge for fine-tuning the column on desktop
      G.aim.touched = true;
      setAimX(G.cannon.x + (e.code === "ArrowLeft" ? -12 : 12));
    }
    else if ((e.code === "Space" || e.code === "Enter")) {
      if (G.mode === "menu") startGame();
      else if (G.mode === "aiming") lockAim();
      else if (G.mode === "win" || G.mode === "gameover") G.mode = "menu";
    }
  });

  function toggleFullscreen() {
    const el = document.getElementById("wrap");
    if (!document.fullscreenElement) { (el.requestFullscreen ? el.requestFullscreen() : null); }
    else { document.exitFullscreen && document.exitFullscreen(); }
  }

  // ============================ RENDER ====================================
  function draw() {
    ctx.save();
    if (G.shake > 0) {
      ctx.translate(rand(-1, 1) * 4 * G.shake, rand(-1, 1) * 4 * G.shake);
    }
    drawBackground();
    drawBoard();
    drawAimGuide();
    drawPins();
    drawEnemies();
    drawBalls();
    drawGolds();
    drawFx();
    drawCastle();
    drawCannon();
    drawGate();
    drawHUD();
    ctx.restore();

    if (G.mode === "aiming") drawAimPhase();
    if (G.mode === "draft") drawDraft();
    if (G.mode === "placing") drawPlacing();
    if (G.mode === "menu") drawMenu();
    if (G.mode === "win") drawEndScreen(true);
    if (G.mode === "gameover") drawEndScreen(false);
  }

  function drawBackground() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#141a2e");
    g.addColorStop(0.5, "#101526");
    g.addColorStop(1, "#0a0d18");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function drawBoard() {
    // band tints
    const bands = [
      { y0: BOARD_Y0, y1: BOARD_Y0 + 3 * CELL, c: "rgba(90,140,255,0.05)" },
      { y0: BOARD_Y0 + 3 * CELL, y1: BOARD_Y0 + 5 * CELL, c: "rgba(255,255,255,0.02)" },
      { y0: BOARD_Y0 + 5 * CELL, y1: BOARD_Y1, c: "rgba(255,90,110,0.05)" },
    ];
    for (const b of bands) { ctx.fillStyle = b.c; ctx.fillRect(BOARD_X0, b.y0, BOARD_W, b.y1 - b.y0); }
    // grid
    ctx.strokeStyle = "rgba(255,255,255,0.04)";
    ctx.lineWidth = 1;
    for (let c = 0; c <= COLS; c++) { ctx.beginPath(); ctx.moveTo(BOARD_X0 + c * CELL, BOARD_Y0); ctx.lineTo(BOARD_X0 + c * CELL, BOARD_Y1); ctx.stroke(); }
    for (let r = 0; r <= ROWS; r++) { ctx.beginPath(); ctx.moveTo(BOARD_X0, BOARD_Y0 + r * CELL); ctx.lineTo(BOARD_X1, BOARD_Y0 + r * CELL); ctx.stroke(); }

    // placement highlights
    if (G.mode === "placing" && G.pending) {
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
        const p = G.board[r][c];
        const ok = !p || p.tier === G.pending.tier;
        if (ok) {
          ctx.fillStyle = p ? "rgba(255,210,74,0.16)" : "rgba(92,232,122,0.12)";
          ctx.fillRect(BOARD_X0 + c * CELL + 3, BOARD_Y0 + r * CELL + 3, CELL - 6, CELL - 6);
        }
      }
    }
    // selection highlight
    if (G.selected) {
      const s = G.selected;
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 2;
      ctx.strokeRect(BOARD_X0 + s.col * CELL + 3, BOARD_Y0 + s.row * CELL + 3, CELL - 6, CELL - 6);
    }
  }

  function drawPins() {
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = G.board[r][c]; if (!p) continue;
      const cc = cellCenter(c, r);
      const col = tierColor(p.tier);
      const pr = PIN_R * (1 + (p.pop || 0) * 0.6); // merge scale-pop
      // body
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, pr, 0, Math.PI * 2);
      const g = ctx.createRadialGradient(cc.x - 6, cc.y - 8, 4, cc.x, cc.y, pr);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(0.25, col);
      g.addColorStop(1, shade(col, -0.35));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "rgba(0,0,0,0.35)";
      ctx.stroke();
      // multiplier label
      ctx.fillStyle = "#0c0e16";
      ctx.font = "bold 17px system-ui, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("×" + tierMult(p.tier), cc.x, cc.y + 1);
      // gnaw indicator
      if (p.gnaw > 0) {
        ctx.beginPath();
        ctx.arc(cc.x, cc.y, PIN_R + 3, -Math.PI / 2, -Math.PI / 2 + (p.gnaw / GNAW_TIME) * Math.PI * 2);
        ctx.strokeStyle = "#ff5d73"; ctx.lineWidth = 3; ctx.stroke();
      }
    }
  }

  function drawEnemies() {
    for (const e of G.enemies) {
      // body
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
      const g = ctx.createRadialGradient(e.x - 4, e.y - 5, 2, e.x, e.y, e.r);
      g.addColorStop(0, "#ff8a8a");
      g.addColorStop(1, "#b3243a");
      ctx.fillStyle = g; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(0,0,0,0.4)"; ctx.stroke();
      // eyes
      ctx.fillStyle = "#1a0a0d";
      ctx.beginPath(); ctx.arc(e.x - 5, e.y - 2, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(e.x + 5, e.y - 2, 2.4, 0, Math.PI * 2); ctx.fill();
      // hp bar
      if (e.hp < e.maxHp) {
        const w = e.r * 2, hpf = clamp(e.hp / e.maxHp, 0, 1);
        ctx.fillStyle = "rgba(0,0,0,0.5)"; ctx.fillRect(e.x - w / 2, e.y - e.r - 8, w, 4);
        ctx.fillStyle = "#5ce87a"; ctx.fillRect(e.x - w / 2, e.y - e.r - 8, w * hpf, 4);
      }
    }
  }

  function drawBalls() {
    const cap = effCap();
    for (const b of G.balls) {
      const frac = clamp(b.charge / cap, 0, 1);
      const hue = 210 - frac * 210; // blue -> red as it nears capacity
      const col = `hsl(${hue},95%,60%)`;
      // glow
      ctx.beginPath();
      ctx.arc(b.x, b.y, BALL_R + 6, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${hue},95%,60%,0.25)`;
      ctx.fill();
      // near-capacity warning: pulsing red ring (about to overload)
      if (frac > 0.68) {
        const pulse = 0.5 + 0.5 * Math.sin(G.t * 22);
        ctx.beginPath();
        ctx.arc(b.x, b.y, BALL_R + 8 + pulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,60,40,${0.35 + 0.5 * pulse})`;
        ctx.lineWidth = 2 + pulse * 2;
        ctx.stroke();
      }
      // body
      ctx.beginPath();
      ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.stroke();
      // charge label
      ctx.fillStyle = "#fff";
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.fillText("×" + Math.round(b.charge), b.x, b.y - BALL_R - 3);
    }
  }

  function drawGolds() {
    for (const g of G.golds) {
      ctx.globalAlpha = clamp(g.life, 0, 1);
      ctx.fillStyle = "#ffd24a";
      ctx.beginPath(); ctx.arc(g.x, g.y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#7a5b00"; ctx.font = "bold 8px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("$", g.x, g.y + 0.5);
      ctx.globalAlpha = 1;
    }
  }

  function drawFx() {
    for (const f of G.fx) {
      if (f.type === "boom") {
        const t = 1 - f.life / 0.5;
        const r = f.r1 * (0.3 + 0.7 * t);
        ctx.globalAlpha = (1 - t) * 0.9;
        ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
        const g = ctx.createRadialGradient(f.x, f.y, r * 0.2, f.x, f.y, r);
        g.addColorStop(0, "rgba(255,240,180,0.95)");
        g.addColorStop(0.5, "rgba(255,140,50,0.7)");
        g.addColorStop(1, "rgba(255,60,40,0)");
        ctx.fillStyle = g; ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === "ring") {
        const t = 1 - f.life / (f.life0 || 0.3);
        const r = (f.r0 || 2) + ((f.r1 || 20) - (f.r0 || 2)) * t;
        ctx.globalAlpha = clamp(f.life * 3, 0, 1);
        ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
        ctx.strokeStyle = f.color || "#fff"; ctx.lineWidth = 2; ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (f.type === "spark") {
        ctx.globalAlpha = clamp(f.life * 5, 0, 1);
        ctx.beginPath(); ctx.arc(f.x, f.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = f.color || "#fff"; ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === "merge") {
        const t = 1 - f.life / 0.45;
        ctx.globalAlpha = 1 - t;
        ctx.beginPath(); ctx.arc(f.x, f.y, PIN_R + t * 14, 0, Math.PI * 2);
        ctx.strokeStyle = f.color || "#fff"; ctx.lineWidth = 3; ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (f.type === "muzzle") {
        ctx.globalAlpha = clamp(f.life * 6, 0, 1);
        ctx.beginPath(); ctx.arc(f.x, f.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,220,120,0.8)"; ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === "shard") {
        ctx.globalAlpha = clamp(f.life * 3, 0, 1);
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r || 3, 0, Math.PI * 2);
        ctx.fillStyle = f.color || "#ffd24a"; ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === "flash") {
        const t = clamp(f.life / 0.12, 0, 1);
        ctx.globalAlpha = t * 0.85;
        ctx.beginPath(); ctx.arc(f.x, f.y, (f.r1 || 30) * (1.1 - t * 0.4), 0, Math.PI * 2);
        ctx.fillStyle = "#fff"; ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }

  function drawCastle() {
    // castle band
    ctx.fillStyle = "#2b3350";
    ctx.fillRect(0, 0, W, CASTLE_Y - 18);
    // battlements
    ctx.fillStyle = "#3a4570";
    for (let x = 0; x < W; x += 32) ctx.fillRect(x, CASTLE_Y - 18, 20, 12);
    ctx.fillRect(0, CASTLE_Y - 8, W, 8);
    // hp bar
    const bw = W - 40, hpf = clamp(G.castle.hp / G.castle.max, 0, 1);
    ctx.fillStyle = "rgba(0,0,0,0.5)"; ctx.fillRect(20, CASTLE_Y - 5, bw, 8);
    ctx.fillStyle = hpf > 0.3 ? "#5ce87a" : "#ff5d73";
    ctx.fillRect(20, CASTLE_Y - 5, bw * hpf, 8);
    ctx.fillStyle = "#fff"; ctx.font = "bold 10px system-ui"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("CASTLE " + Math.ceil(G.castle.hp), 22, CASTLE_Y - 14);
  }

  function drawCannon() {
    const x = G.cannon.x, y = CANNON_Y;
    // During the aim phase the cooldown is frozen, but the ball should read as
    // loaded — it's the thing the player is positioning.
    const ready = G.mode === "aiming" || G.cannon.timer <= 0;
    const load = ready ? 1 : 1 - clamp(G.cannon.timer / fireCooldown(), 0, 1);

    ctx.fillStyle = "#8090b8";
    ctx.beginPath(); ctx.arc(x, y - 4, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#5a6690";
    ctx.fillRect(x - 6, y - 2, 12, 14); // barrel pointing down
    ctx.fillStyle = ready ? "#aab6e0" : "#6d78a0";
    ctx.beginPath(); ctx.arc(x, y - 4, 4, 0, Math.PI * 2); ctx.fill();

    // reload sweep around the muzzle
    if (!ready) {
      ctx.beginPath();
      ctx.arc(x, y - 4, 15, -Math.PI / 2, -Math.PI / 2 + load * Math.PI * 2);
      ctx.strokeStyle = "rgba(120,200,255,0.7)";
      ctx.lineWidth = 2.5; ctx.stroke();
    }

    // Locked-for-the-wave bracket, so a fixed cannon never reads as a stuck one.
    if (G.mode === "playing") {
      ctx.strokeStyle = "rgba(150,195,255,0.45)"; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - 15, y - 14); ctx.lineTo(x - 15, y - 18); ctx.lineTo(x - 9, y - 18);
      ctx.moveTo(x + 15, y - 14); ctx.lineTo(x + 15, y - 18); ctx.lineTo(x + 9, y - 18);
      ctx.stroke();
    }

    // the ball waiting at the muzzle — this is what the player is aiming
    const by = y + 16;
    if (ready) {
      const pulse = 0.5 + 0.5 * Math.sin(G.t * 6);
      ctx.beginPath(); ctx.arc(x, by, BALL_R + 5 + pulse * 2, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(90,170,255,0.22)"; ctx.fill();
      ctx.beginPath(); ctx.arc(x, by, BALL_R, 0, Math.PI * 2);
      ctx.fillStyle = "hsl(210,95%,60%)"; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.8)"; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.arc(x, by, BALL_R * (0.45 + 0.55 * load), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(140,165,220,0.45)"; ctx.fill();
    }
  }

  // Dashed line from the muzzle to the first pin row: honest about what the
  // player actually controls (the entry column), not where the ball ends up —
  // past the first pin the plinko bounces own the trajectory. During the aim
  // phase the whole column lights up too, so the choice is legible at a glance.
  function drawAimGuide() {
    const aiming = G.mode === "aiming";
    if (!aiming && G.mode !== "playing") return;
    const x = G.cannon.x;
    const ty = BOARD_Y0 + CELL * 1.15;

    if (aiming) {
      const cx = BOARD_X0 + aimCol() * CELL;
      ctx.fillStyle = "rgba(120,200,255,0.07)";
      ctx.fillRect(cx, BOARD_Y0, CELL, BOARD_H);
      ctx.strokeStyle = "rgba(120,200,255,0.28)"; ctx.lineWidth = 1;
      ctx.strokeRect(cx + 0.5, BOARD_Y0 + 0.5, CELL - 1, BOARD_H - 1);
    }

    ctx.save();
    ctx.setLineDash([6, 7]);
    ctx.lineDashOffset = -G.t * 40;
    ctx.strokeStyle = aiming ? "rgba(120,200,255,0.7)" : "rgba(120,200,255,0.18)";
    ctx.lineWidth = aiming ? 2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x, CANNON_Y + 26);
    ctx.lineTo(x, ty);
    ctx.stroke();
    ctx.restore();
    if (aiming) {
      ctx.beginPath();
      ctx.moveTo(x - 5, ty - 7); ctx.lineTo(x + 5, ty - 7); ctx.lineTo(x, ty);
      ctx.closePath();
      ctx.fillStyle = "rgba(120,200,255,0.85)"; ctx.fill();
    }
  }

  // Aim-phase overlay. Sits low over the deep band — the rows the player is
  // reading to make this decision are the upper ones, so keep those clear.
  function drawAimPhase() {
    const pw = 340, ph = 50;
    const px = (W - pw) / 2, py = BOARD_Y1 - ph - 14;
    ctx.fillStyle = "rgba(6,8,16,0.82)";
    drawRoundRect(px, py, pw, ph, 12); ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(120,200,255,0.5)"; ctx.stroke();

    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#cfe4ff"; ctx.font = "bold 13px system-ui";
    ctx.fillText(`DALGA ${G.wave} · TOPUN KONUMUNU SEÇ`, W / 2, py + 17);
    ctx.fillStyle = "rgba(150,195,255,0.85)"; ctx.font = "11px system-ui";
    ctx.fillText(G.aim.touched ? "bırak = kilitle ve dalgayı başlat"
                               : "basılı tut · sağa sola kaydır · bırak = kilitle",
                 W / 2, py + 35);
  }

  function drawGate() {
    ctx.fillStyle = "#241a1a";
    ctx.fillRect(0, BOARD_Y1 + 6, W, H - BOARD_Y1 - 6);
    ctx.fillStyle = "#3a2a2a";
    const gw = 120;
    ctx.fillRect((W - gw) / 2, BOARD_Y1 + 6, gw, H - BOARD_Y1 - 6);
    ctx.fillStyle = "#0a0608";
    ctx.beginPath();
    ctx.moveTo((W - gw) / 2 + 14, H);
    ctx.lineTo((W - gw) / 2 + 14, BOARD_Y1 + 30);
    ctx.quadraticCurveTo(W / 2, BOARD_Y1 + 8, (W + gw) / 2 - 14, BOARD_Y1 + 30);
    ctx.lineTo((W + gw) / 2 - 14, H);
    ctx.fill();
    ctx.fillStyle = "#6b4a3a"; ctx.font = "bold 9px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("GATE", W / 2, H - 10);
  }

  function drawHUD() {
    // top-right: wave + gold
    ctx.fillStyle = "#cfd6ff"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "right"; ctx.textBaseline = "top";
    ctx.fillText("WAVE " + G.wave + "/" + TOTAL_WAVES, W - 12, 6);
    ctx.fillStyle = "#ffd24a"; ctx.textAlign = "left";
    ctx.fillText("⬤ " + G.gold, 12, 6);
    // runes summary (small, left)
    const rs = [];
    if (G.runes.rapid) rs.push("RF×" + G.runes.rapid);
    if (G.runes.heavy) rs.push("HB");
    if (G.runes.bigBoom) rs.push("BB");
    if (rs.length) {
      ctx.fillStyle = "#c58bff"; ctx.font = "10px system-ui"; ctx.textAlign = "left";
      ctx.fillText(rs.join(" "), 12, 20);
    }
    if (muted) {
      ctx.fillStyle = "#8892b0"; ctx.font = "10px system-ui"; ctx.textAlign = "left";
      ctx.fillText("♪ off (m)", 12, 34);
    }
    // banner (placement hints)
    if (G.banner) {
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.fillRect(0, BOARD_Y0 - 22, W, 20);
      ctx.fillStyle = "#fff"; ctx.font = "12px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(G.banner, W / 2, BOARD_Y0 - 12);
    }
  }

  function drawDraft() {
    ctx.fillStyle = "rgba(6,8,16,0.78)";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#fff"; ctx.font = "bold 22px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("DALGA " + G.wave + " TEMİZLENDİ", W / 2, 150);
    ctx.font = "13px system-ui"; ctx.fillStyle = "#aab";
    ctx.fillText("Bir kart seç", W / 2, 182);

    for (const uc of G.ui.cards) {
      const card = uc.card;
      drawRoundRect(uc.x, uc.y, uc.w, uc.h, 12);
      ctx.fillStyle = "#1a2036"; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = card.color; ctx.stroke();
      // color chip
      ctx.fillStyle = card.color;
      drawRoundRect(uc.x + 12, uc.y + 14, uc.w - 24, 46, 8); ctx.fill();
      ctx.fillStyle = "#0c0e16"; ctx.font = "bold 13px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(cardTypeTag(card), uc.x + uc.w / 2, uc.y + 37);
      // label
      ctx.fillStyle = "#fff"; ctx.font = "bold 13px system-ui";
      wrapText(card.label, uc.x + uc.w / 2, uc.y + 88, uc.w - 16, 16);
      // desc
      ctx.fillStyle = "#aab"; ctx.font = "11px system-ui";
      wrapText(card.desc, uc.x + uc.w / 2, uc.y + 128, uc.w - 18, 14);
    }
    // reroll
    const rb = G.ui.reroll;
    const canReroll = G.gold >= G.draft.rerollCost;
    drawRoundRect(rb.x, rb.y, rb.w, rb.h, 10);
    ctx.fillStyle = canReroll ? "#2a3350" : "#1a1e2c"; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = canReroll ? "#ffd24a" : "#444"; ctx.stroke();
    ctx.fillStyle = canReroll ? "#ffd24a" : "#666"; ctx.font = "bold 13px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("YENİDEN ÇEK  (⬤" + G.draft.rerollCost + ")", rb.x + rb.w / 2, rb.y + rb.h / 2);
  }

  function cardTypeTag(card) {
    if (card.type === "pin") return "PIN";
    if (card.type === "rune") return "RÜN";
    return "ZEMİN";
  }

  function drawPlacing() {
    // dim only the top strip so the board stays fully visible
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(0, 0, W, BOARD_Y0 - 2);
    if (G.pending) {
      const cx = W / 2, cy = 40;
      ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2);
      ctx.fillStyle = tierColor(G.pending.tier); ctx.fill();
      ctx.fillStyle = "#0c0e16"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("×" + tierMult(G.pending.tier), cx, cy + 1);
      ctx.fillStyle = "#fff"; ctx.font = "bold 13px system-ui";
      ctx.fillText("PIN yerleştir", cx, cy + 30);
    }
  }

  function drawMenu() {
    ctx.fillStyle = "rgba(6,8,16,0.82)"; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffd24a"; ctx.font = "bold 40px system-ui"; ctx.textBaseline = "middle";
    ctx.fillText("MERGE", W / 2, 220);
    ctx.fillStyle = "#ff5d73";
    ctx.fillText("SIEGE", W / 2, 268);
    ctx.fillStyle = "#cfd6ff"; ctx.font = "14px system-ui";
    const lines = [
      "Top otomatik ateş eder — nişan yok.",
      "Gülleler pin'lere çarptıkça YÜK toplar (çarpımsal).",
      "Yük ×100'e ulaşınca PATLAR — düşman cephesinde dolsun!",
      "",
      "Pin'e dokun → seç, aynı tier'a dokun → MERGE.",
      "Merge gücü yukarı taşır ve derin bandı boşaltır.",
      "Dalga sonunda kart seç. Kaleyi koru.",
      "",
      "f = tam ekran   •   m = ses aç/kapa",
    ];
    let y = 330;
    for (const l of lines) { ctx.fillText(l, W / 2, y); y += 22; }
    ctx.fillStyle = "#fff"; ctx.font = "bold 18px system-ui";
    ctx.fillText((Math.floor(G.t * 2) % 2 ? "▶ BAŞLAMAK İÇİN DOKUN" : "BAŞLAMAK İÇİN DOKUN"), W / 2, 560);
  }

  function drawEndScreen(win) {
    ctx.fillStyle = win ? "rgba(10,30,16,0.85)" : "rgba(30,8,12,0.85)";
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = win ? "#5ce87a" : "#ff5d73"; ctx.font = "bold 34px system-ui";
    ctx.fillText(win ? "ZAFER!" : "KALE DÜŞTÜ", W / 2, 300);
    ctx.fillStyle = "#fff"; ctx.font = "15px system-ui";
    ctx.fillText("Dalga " + G.wave + "/" + TOTAL_WAVES + "   •   Kill " + G.kills + "   •   Altın " + G.gold, W / 2, 350);
    ctx.font = "bold 16px system-ui";
    ctx.fillText("Tekrar için DOKUN", W / 2, 410);
  }

  // ---- draw helpers -------------------------------------------------------
  function drawRoundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function wrapText(text, cx, y, maxW, lh) {
    const words = String(text).split(" ");
    let line = "", lines = [];
    for (const w of words) {
      const test = line ? line + " " + w : w;
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
    let yy = y - ((lines.length - 1) * lh) / 2;
    for (const l of lines) { ctx.fillText(l, cx, yy); yy += lh; }
  }
  function shade(hex, amt) {
    // hex like #rrggbb -> darken/lighten
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    r = clamp(Math.round(r + r * amt), 0, 255);
    g = clamp(Math.round(g + g * amt), 0, 255);
    b = clamp(Math.round(b + b * amt), 0, 255);
    return `rgb(${r},${g},${b})`;
  }

  // ============================ TEXT STATE =================================
  function render_game_to_text() {
    const pins = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = G.board[r][c];
      if (p) {
        const cc = cellCenter(c, r);
        pins.push({ col: c, row: r, band: bandOfRow(r), x: Math.round(cc.x), y: Math.round(cc.y), tier: p.tier, mult: tierMult(p.tier) });
      }
    }
    const payload = {
      coord: "origin top-left; x→right, y→down; castle top (y≈0), gate bottom (y≈720); enemies climb up (−y); balls fall down (+y)",
      mode: G.mode,
      wave: G.wave, totalWaves: TOTAL_WAVES,
      castleHP: Math.ceil(G.castle.hp), castleMax: G.castle.max,
      gold: G.gold, kills: G.kills,
      capacity: Math.round(effCap()),
      cannon: {
        x: Math.round(G.cannon.x), y: CANNON_Y,
        cooldown: +fireCooldown().toFixed(2), timer: +G.cannon.timer.toFixed(2),
        ready: G.cannon.timer <= 0,
        col: aimCol(),
        locked: G.mode === "playing",
        control: "mode 'aiming' at each wave start: drag left/right, release to lock. Then it auto-fires from there for the whole wave.",
      },
      aim: { active: G.aim.active, touched: G.aim.touched },
      runes: { rapid: G.runes.rapid, heavy: G.runes.heavy, bigBoom: G.runes.bigBoom },
      spawn: { spawned: G.spawn.done, total: G.spawn.count },
      board: { cols: COLS, rows: ROWS, x0: BOARD_X0, y0: BOARD_Y0, cell: CELL },
      pins,
      balls: G.balls.map((b) => ({ x: Math.round(b.x), y: Math.round(b.y), charge: Math.round(b.charge), vy: Math.round(b.vy) })),
      enemies: G.enemies.map((e) => ({ x: Math.round(e.x), y: Math.round(e.y), hp: Math.ceil(e.hp), maxHp: e.maxHp, r: e.r })),
      selected: G.selected,
      pending: G.pending,
      draft: G.draft ? G.draft.cards.map((c) => ({ type: c.type, label: c.label, tier: c.tier || null })) : null,
      banner: G.banner,
    };
    return JSON.stringify(payload);
  }
  window.render_game_to_text = render_game_to_text;

  // ============================ MAIN LOOP =================================
  let last = performance.now();
  function frame(now) {
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 1 / 30) dt = 1 / 30; // clamp big gaps
    if (dt < 0) dt = 0;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  // init
  G.board = emptyBoard();
  seedStartingPins();
  requestAnimationFrame(frame);
})();
