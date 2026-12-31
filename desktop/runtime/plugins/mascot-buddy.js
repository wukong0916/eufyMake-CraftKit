/*!
 * eufyMake Studio - 安可 & E宝 桌面互动小助手 (mascot-buddy v1.7.3)
 * -------------------------------------------------------------------------
 * 支持五态外观与 4 档尺寸：
 *   - 安可Q版 / 安可·Live2D(WebGL2 动态全身骨骼+独立双臂+抬手挥手替换槽+视频动捕动作+^ ^/> <眼组) / 安可·立绘 / E宝 / 极简按钮
 *   - Live2D 模式按需懒加载（未选用时 0 GPU / 0 内存开销；隐藏或专注大画布时自动休眠）
 *   - 单击：开关插件总控台（Live2D 下区分点击呆毛/摸头/戳脸/点袖子牵手触发不同动作与台词）
 *   - 拖拽：任意移动位置并自动记忆（实时躯干/双臂/发丝弹簧惯性跟动）；双击归位
 *   - 右键：切换表情 / 镜头（全身/半身）/ 灵活度预设（沉静/灵动/活泼）/ 尺寸 / 外观 / 快捷工具
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'mascot-buddy';
  const VERSION = '1.7.3';
  const CAP = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (EM.capabilities || { loopback: true, staticAssetsOnly: false });
  const STATIC_ASSETS = (typeof __CRAFTKIT_STATIC_ASSETS__ !== 'undefined' && __CRAFTKIT_STATIC_ASSETS__) || (typeof EM.getStaticAssets === 'function' ? EM.getStaticAssets() : null);
  function getBridgeBase() {
    if (!CAP.loopback) return '';
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }
  function assetBase() {
    if (CAP.staticAssetsOnly) {
      return (STATIC_ASSETS && STATIC_ASSETS.valid && STATIC_ASSETS.baseUrl) ? STATIC_ASSETS.baseUrl.replace(/\/+$/, '') : '';
    }
    return String(window.__EM_ASSET_BASE__ || getBridgeBase()).replace(/\/+$/, '');
  }
  function isAllowedStaticSprite(pack, file) {
    if (!STATIC_ASSETS || !STATIC_ASSETS.valid || !STATIC_ASSETS.packs) return false;
    const list = STATIC_ASSETS.packs[pack];
    return Array.isArray(list) && list.includes(file);
  }
  function isAllowedStaticLive2D(file) {
    return !!(STATIC_ASSETS && STATIC_ASSETS.valid && Array.isArray(STATIC_ASSETS.live2d) && STATIC_ASSETS.live2d.includes(file));
  }
  const LS_KEY = 'em_mascot_buddy_v1';
  const HOST_ID = 'em-mascot-buddy-host';

  if (window.__EM_MASCOT && typeof window.__EM_MASCOT.stop === 'function') {
    try { window.__EM_MASCOT.stop(); } catch (_) {}
  }

  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; }
  })();

  const VALID_SKINS = ['anko', 'anko-ssr', 'anko-live2d', 'ebo', 'pill'];
  const FEEL_PRESETS = {
    calm:   { label: '沉静', agility: 0.65, arms: 0.65, follow: 0.80 },
    lively: { label: '灵动', agility: 1.00, arms: 1.00, follow: 1.00 },
    bouncy: { label: '活泼', agility: 1.38, arms: 1.35, follow: 1.25 },
  };
  function normalizeSize(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 108;
    if (n === 76) return 84;
    if (n === 96) return 108;
    if (n === 124) return 148;
    return Math.max(64, Math.min(240, Math.round(n)));
  }

  const S = {
    started: false,
    skin: VALID_SKINS.includes(saved.skin) ? saved.skin : 'anko',
    size: normalizeSize(saved.size),
    l2dView: saved.l2dView === 'bust' ? 'bust' : 'full',
    l2dFeel: FEEL_PRESETS[saved.l2dFeel] ? saved.l2dFeel : 'lively',
    pos: (saved.pos && Number.isFinite(saved.pos.x) && Number.isFinite(saved.pos.y)) ? saved.pos : null,
    manualMood: '',
    curMood: 'idle',
    spriteBroken: false,
    live2dAvailable: false,
    live2dBroken: false,
    isDragging: false,
    availablePacks: {
      anko: ['idle.webp', 'cuddle.webp', 'nap.webp', 'idle.png', 'cuddle.png', 'snapshot.png', 'flower.png', 'nap.png', 'alert.png'],
      'anko-ssr': ['idle.png', 'cuddle.png', 'flower.png', 'alert.png'],
    },
    lastActivityAt: Date.now(),
    wasBusy: false,
    celebrateUntil: 0,
    cuddleUntil: 0,
    dismissedCancelAt: 0,
    menuOpen: false,
  };

  function getBoxSize() {
    const base = S.size || 108;
    if (S.skin === 'ebo') {
      const side = Math.max(54, Math.round(base * 0.74));
      return { w: side, h: side };
    }
    if (S.skin === 'anko-live2d') {
      const maxH = Math.max(150, (window.innerHeight || 900) - 56);
      if (S.l2dView === 'bust') {
        const h = Math.min(maxH, Math.round(base * 1.44));
        const w = Math.round(h * 0.86);
        return { w, h };
      }
      const h = Math.min(maxH, Math.round(base * 1.66));
      const w = Math.round(h * 0.62);
      return { w, h };
    }
    if (S.skin === 'anko-ssr') {
      const maxH = Math.max(140, (window.innerHeight || 900) - 56);
      const h = Math.min(maxH, Math.round(base * 1.56));
      const w = Math.round(h * 0.56);
      return { w, h };
    }
    return { w: base, h: base };
  }

  const H = { root: null, shadow: null, wrap: null, img: null, canvas: null, bubble: null, menu: null, timer: 0, bubbleTimer: 0 };

  function makeSpring() { return { p: 0, v: 0 }; }
  function stepSpring(sp, target, stiffness, damping, dt, minV, maxV) {
    const acc = (target - sp.p) * stiffness - sp.v * damping;
    sp.v += acc * dt;
    sp.p += sp.v * dt;
    if (sp.p < minV) { sp.p = minV; sp.v *= -0.25; }
    else if (sp.p > maxV) { sp.p = maxV; sp.v *= -0.25; }
    return sp.p;
  }

  const L2D = {
    loading: false,
    ready: false,
    hasArms: false,
    hasPoseWave: false,
    choreoTimers: [],
    player: null,
    motion: null,
    model: null,
    rafId: 0,
    gazeX: 0,
    gazeY: 0,
    gazeActive: false,
    gazeUntil: 0,
    dragVx: 0,
    spHeadZ: makeSpring(),
    spBodyX: makeSpring(),
    spBodyY: makeSpring(),
    spBodyZ: makeSpring(),
    spArmL: makeSpring(),
    spArmR: makeSpring(),
    spElbowL: makeSpring(),
    spElbowR: makeSpring(),
    waveStartMs: 0,
    waveSide: 'L',
    lastTickMs: 0,
    clockS: 0,
    talkUntil: 0,
    talkSeed: 0,
    lastAppliedMood: '',
    lastExpr: '',
  };

  function saveCfg() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        skin: S.skin,
        size: S.size,
        l2dView: S.l2dView,
        l2dFeel: S.l2dFeel,
        pos: S.pos,
      }));
    } catch (_) {}
  }

  function pageName() {
    try { return (window.EM505 && EM505.page()) || (EM.page && EM.page()) || ''; } catch (_) { return ''; }
  }

  function pickSpriteFile(skin, mood) {
    const files = S.availablePacks[skin] || S.availablePacks.anko || [];
    const orderMap = {
      idle: ['idle.webp', 'idle.png'],
      cuddle: ['cuddle.webp', 'cuddle.png', 'flower.png', 'laser.webp', 'laser.png', 'idle.webp', 'idle.png'],
      nap: ['nap.webp', 'nap.png', 'idle.webp', 'idle.png'],
      snapshot: ['snapshot.webp', 'snapshot.png', 'cuddle.png', 'cold.webp', 'cold.png', 'idle.webp', 'idle.png'],
      flower: ['flower.webp', 'flower.png', 'done.webp', 'done.png', 'idle.webp', 'idle.png'],
      alert: ['alert.webp', 'alert.png', 'flower.png', 'uv.webp', 'uv.png', 'idle.webp', 'idle.png'],
      drag: ['drag.webp', 'drag.png', 'flower.png', 'alert.webp', 'alert.png', 'idle.webp', 'idle.png'],
    };
    const cands = orderMap[mood] || orderMap.idle;
    const base = assetBase();
    if (CAP.staticAssetsOnly) {
      if (!base) return '';
      for (const f of cands) {
        if (files.includes(f) && isAllowedStaticSprite(skin, f)) return `${base}/sprites/${skin}/${f}`;
      }
      if (skin !== 'anko') return pickSpriteFile('anko', mood);
      return isAllowedStaticSprite('anko', 'idle.webp') ? `${base}/sprites/anko/idle.webp` : '';
    }
    for (const f of cands) {
      if (files.includes(f)) return `${base}/v1/assets/sprites/${skin}/${f}`;
    }
    if (skin !== 'anko') return pickSpriteFile('anko', mood);
    return `${base}/v1/assets/sprites/anko/idle.webp`;
  }

  function applyLive2DCamera() {
    if (!L2D.player || !L2D.model) return;
    const cw = L2D.model.canvas.width;
    const ch = L2D.model.canvas.height;
    if (S.l2dView === 'bust') {
      L2D.player.setView({ x: 0, y: ch * 0.5 - 615, width: 1200, height: 1320 });
    } else {
      L2D.player.setView({ x: 0, y: 15, width: cw * 1.16, height: ch * 1.12 });
    }
  }

  function stopLive2DLoop() {
    if (L2D.rafId) {
      cancelAnimationFrame(L2D.rafId);
      L2D.rafId = 0;
    }
  }

  function clearL2DChoreo() {
    while (L2D.choreoTimers.length) {
      clearTimeout(L2D.choreoTimers.pop());
    }
  }

  function playL2DWave(expr = 'laugh') {
    if (!L2D.ready || !L2D.motion) return;
    clearL2DChoreo();
    if (L2D.hasPoseWave && L2D.model?.motions?.Wave) {
      L2D.motion.playMotion('Wave', 0);
      L2D.motion.playExpression(expr);
      L2D.lastExpr = expr;
      L2D.choreoTimers.push(setTimeout(() => {
        if (L2D.ready && L2D.motion && !S.manualMood && L2D.lastExpr === expr) {
          L2D.motion.stopExpression();
          L2D.lastExpr = '';
        }
      }, 2250));
    } else if (L2D.hasArms) {
      L2D.waveStartMs = performance.now();
      L2D.waveSide = 'L';
      L2D.motion.playExpression('smile');
    }
  }

  function playL2DShowcase() {
    if (!L2D.ready || !L2D.motion || !L2D.model?.motions?.VideoShowcase) return;
    clearL2DChoreo();
    L2D.motion.playMotion('VideoShowcase', 0);
    L2D.choreoTimers.push(setTimeout(() => {
      if (L2D.ready && L2D.motion) { L2D.motion.playExpression('laugh'); L2D.lastExpr = 'laugh'; }
    }, 2750));
    L2D.choreoTimers.push(setTimeout(() => {
      if (L2D.ready && L2D.motion && !S.manualMood && L2D.lastExpr === 'laugh') {
        L2D.motion.stopExpression();
        L2D.lastExpr = '';
      }
    }, 4750));
  }

  function destroyLive2D() {
    // F35: 销毁时递增代次，使任何在途过期初始化自动失效且无法破坏新一代加载锁
    L2D.loadGen = (L2D.loadGen || 0) + 1;
    clearL2DChoreo();
    stopLive2DLoop();
    if (L2D.player) {
      try { L2D.player.destroy(); } catch (_) {}
    }
    L2D.player = null;
    L2D.motion = null;
    L2D.model = null;
    L2D.ready = false;
    L2D.hasArms = false;
    L2D.hasPoseWave = false;
    L2D.loading = false;
    L2D.lastAppliedMood = '';
    L2D.lastExpr = '';
  }

  function startLive2DLoop() {
    if (L2D.rafId || !L2D.ready || !L2D.player || !L2D.motion) return;
    const SP = (window.IkiLive2D && window.IkiLive2D.StandardParameter) || {};
    function step(now) {
      if (!S.started || S.skin !== 'anko-live2d' || !L2D.ready || isMascotHidden() || document.hidden) {
        L2D.rafId = 0;
        return;
      }
      L2D.rafId = requestAnimationFrame(step);
      const dt = L2D.lastTickMs ? Math.min(0.05, Math.max(0.001, (now - L2D.lastTickMs) / 1000)) : 0.016;
      L2D.lastTickMs = now;
      L2D.clockS += dt;
      const t = L2D.clockS;
      const feel = FEEL_PRESETS[S.l2dFeel] || FEEL_PRESETS.lively;
      const ag = feel.agility;
      const armK = feel.arms;
      const spd = feel.follow;

      const wantGaze = L2D.gazeActive && now < L2D.gazeUntil && !S.isDragging;
      if (wantGaze) {
        L2D.motion.setGazeTarget(L2D.gazeX, L2D.gazeY);
      } else {
        L2D.motion.clearGazeTarget();
      }

      L2D.motion.update(now);

      const p = L2D.player;
      const breath = p.getParameter(SP.Breath || 'ParamBreath');
      const bodyFree = L2D.motion.activeLoop() === 'Idle' && !L2D.motion.activeMotion();

      // Decay drag velocity smoothly
      if (!S.isDragging) L2D.dragVx *= Math.exp(-dt * 8.0);
      const dragNorm = Math.max(-1, Math.min(1, -L2D.dragVx / 22));

      // Living organic idle breathing & micro weight shift
      const idleBX = (0.62 * Math.sin(t * 0.71) + 0.38 * Math.sin(t * 1.19 + 1.1)) * 1.45 * ag;
      const idleBY = (breath - 0.35) * 2.2 * ag + Math.sin(t * 0.93 + 0.5) * 0.5 * ag;
      const idleBZ = (0.65 * Math.sin(t * 0.57 + 0.9) + 0.35 * Math.sin(t * 1.03 + 2.2)) * 1.0 * ag;

      const targetHeadZ = S.isDragging ? dragNorm * 10.5 * ag : (wantGaze ? L2D.gazeX * 4.8 * ag : 0);
      const targetBodyX = S.isDragging ? dragNorm * 6.5 * ag : idleBX + (wantGaze ? L2D.gazeX * 5.2 * ag : 0);
      const targetBodyY = idleBY + (wantGaze ? L2D.gazeY * 3.4 * ag : 0);
      const targetBodyZ = S.isDragging ? dragNorm * 3.5 * ag : idleBZ + (wantGaze ? L2D.gazeX * 2.2 * ag : 0);

      const hz = stepSpring(L2D.spHeadZ, targetHeadZ, 52 * spd, 10.0 * Math.sqrt(spd), dt, -15, 15);
      const bx = stepSpring(L2D.spBodyX, targetBodyX, 30 * spd, 7.6 * Math.sqrt(spd), dt, -9.0, 9.0);
      const by = stepSpring(L2D.spBodyY, targetBodyY, 26 * spd, 7.4 * Math.sqrt(spd), dt, -6.5, 6.5);
      const bz = stepSpring(L2D.spBodyZ, targetBodyZ, 24 * spd, 6.8 * Math.sqrt(spd), dt, -5.0, 5.0);

      if (!L2D.motion.activeMotion() && Math.abs(hz) > 0.01) {
        p.setParameter(SP.AngleZ || 'ParamAngleZ', p.getParameter(SP.AngleZ || 'ParamAngleZ') + hz);
      }

      if (bodyFree) {
        p.setParameter(SP.BodyAngleX || 'ParamBodyAngleX', bx);
        p.setParameter(SP.BodyAngleY || 'ParamBodyAngleY', by);
        p.setParameter(SP.BodyAngleZ || 'ParamBodyAngleZ', bz);
      }

      // Articulated arms follow-through (breathing + balance + drag swing + greeting wave)
      if (L2D.hasArms && !L2D.motion.activeMotion()) {
        const swayVelLag = Math.max(-6, Math.min(6, -L2D.spBodyZ.v * 0.40));
        const dragSpread = S.isDragging ? Math.min(10, Math.abs(dragNorm) * 9.5 + 3.5) : 0;
        const gazeLiftL = wantGaze ? Math.max(0, L2D.gazeX) * 4.2 : 0;
        const gazeLiftR = wantGaze ? Math.max(0, -L2D.gazeX) * 4.2 : 0;

        let tArmL = (breath * 2.1 + dragSpread + gazeLiftL + swayVelLag) * armK;
        let tArmR = (breath * 2.1 + dragSpread + gazeLiftR - swayVelLag) * armK;
        let tElbL = (breath * 2.2 + dragSpread * 0.5 + gazeLiftL * 0.4) * armK;
        let tElbR = (breath * 2.2 + dragSpread * 0.5 + gazeLiftR * 0.4) * armK;

        if (L2D.waveStartMs && now >= L2D.waveStartMs) {
          const wt = (now - L2D.waveStartMs) / 1000;
          const dur = 1.65;
          if (wt < dur) {
            const env = Math.pow(Math.sin(Math.PI * Math.min(1, wt / dur)), 0.72);
            const osc = Math.sin(wt * Math.PI * 3.4) * 5.0;
            const wArm = (16.0 + osc) * env;
            const wElb = (10.0 + osc * 0.4) * env;
            if (L2D.waveSide === 'L' || L2D.waveSide === 'both') { tArmL = Math.max(tArmL, wArm); tElbL = Math.max(tElbL, wElb); }
            if (L2D.waveSide === 'R' || L2D.waveSide === 'both') { tArmR = Math.max(tArmR, wArm); tElbR = Math.max(tElbR, wElb); }
          } else {
            L2D.waveStartMs = 0;
          }
        }

        const dArmL = stepSpring(L2D.spArmL, tArmL, 26 * spd, 6.4 * Math.sqrt(spd), dt, -6, 24);
        const dArmR = stepSpring(L2D.spArmR, tArmR, 26 * spd, 6.4 * Math.sqrt(spd), dt, -6, 24);
        const dElbL = stepSpring(L2D.spElbowL, tElbL, 28 * spd, 7.2 * Math.sqrt(spd), dt, -4, 14);
        const dElbR = stepSpring(L2D.spElbowR, tElbR, 28 * spd, 7.2 * Math.sqrt(spd), dt, -4, 14);

        p.setParameter('ParamArmL', p.getParameter('ParamArmL') + dArmL);
        p.setParameter('ParamArmR', p.getParameter('ParamArmR') + dArmR);
        p.setParameter('ParamElbowL', Math.min(15, p.getParameter('ParamElbowL') + dElbL));
        p.setParameter('ParamElbowR', Math.min(15, p.getParameter('ParamElbowR') + dElbR));
      }

      // Speech bubble lip-sync animation
      if (now < L2D.talkUntil) {
        const ts = now * 0.001 + L2D.talkSeed;
        const env = Math.min(1, (L2D.talkUntil - now) / 240);
        const v = Math.max(0, Math.min(1, (0.5 + 0.5 * Math.sin(ts * 15.2) * Math.cos(ts * 5.8 + 0.6)) * 0.86 * env));
        p.setParameter(SP.MouthOpen || 'ParamMouthOpenY', v);
      }

      p.renderFrame();
    }
    L2D.rafId = requestAnimationFrame(step);
  }

  async function ensureLive2DRuntimeLoaded() {
    // F08: 正式发行版由 build-bundle.mjs 静态内置 @ikijs WebGL2 运行库，运行时 0 HTTP new Function / 动态 <script> 执行！
    if (window.IkiLive2D && window.IkiLive2D.IkiPlayer && window.IkiLive2D.loadIkiModel) {
      return window.IkiLive2D;
    }
    throw new Error('IkiLive2D static runtime not bundled');
  }

  async function ensureLive2DReady() {
    if (L2D.ready || L2D.loading || !H.canvas || S.skin !== 'anko-live2d') return;
    L2D.loading = true;
    const myGen = (L2D.loadGen = (L2D.loadGen || 0) + 1);
    S.live2dBroken = false;
    let localPlayer = null;
    try {
      const base = assetBase();
      const RT = await ensureLive2DRuntimeLoaded();
      if (CAP.staticAssetsOnly && (!base || !isAllowedStaticLive2D('anko.iki'))) {
        throw new Error('Static extension Live2D asset unavailable');
      }
      const ikiUrl = CAP.staticAssetsOnly ? `${base}/live2d/anko.iki` : `${base}/v1/assets/live2d/anko.iki?v=${VERSION}`;
      const resp = await fetch(ikiUrl, { cache: 'no-store' });
      if (!resp.ok) throw new Error('anko.iki HTTP ' + resp.status);
      const jsonText = await resp.text();
      if (!S.started || S.skin !== 'anko-live2d' || !H.canvas || L2D.loadGen !== myGen) {
        if (L2D.loadGen === myGen) L2D.loading = false;
        return;
      }
      const model = RT.loadIkiModel(jsonText);
      localPlayer = new RT.IkiPlayer(H.canvas);
      await localPlayer.load(model);
      if (!S.started || S.skin !== 'anko-live2d' || L2D.loadGen !== myGen) {
        try { localPlayer.destroy(); } catch (_) {}
        localPlayer = null;
        if (L2D.loadGen === myGen) L2D.loading = false;
        return;
      }
      const boundPlayer = localPlayer;
      const motion = new RT.IkiMotion(
        model,
        (id) => (L2D.player === boundPlayer ? boundPlayer.getParameter(id) : 0),
        (id, val) => { if (L2D.player === boundPlayer) boundPlayer.setParameter(id, val); },
      );
      L2D.model = model;
      L2D.hasArms = (model.parameters || []).some((p) => p.id === 'ParamArmL' || p.id === 'ParamArmR');
      L2D.hasPoseWave = (model.parameters || []).some((p) => p.id === 'ParamArmPoseL');
      L2D.player = localPlayer;
      localPlayer = null;
      L2D.motion = motion;
      L2D.ready = true;
      L2D.loading = false;
      S.live2dAvailable = true;
      S.spriteBroken = false;
      applyLive2DCamera();
      applyLive2DMood(computeAutoMood(), true);
      startLive2DLoop();
    } catch (err) {
      if (localPlayer) { try { localPlayer.destroy(); } catch (_) {} localPlayer = null; }
      if (L2D.loadGen === myGen) L2D.loading = false;
      if (L2D.loadGen !== myGen) return;
      S.live2dBroken = true;
      console.warn('[CraftKit Mascot] Live2D init failed, falling back to sprite:', err);
      S.skin = (S.availablePacks['anko-ssr'] && S.availablePacks['anko-ssr'].length) ? 'anko-ssr' : 'anko';
      saveCfg();
      syncVisualMode();
      applyPos();
      applyMood(true);
      showBubble('…Live2D 资源未就绪，已临时切回立绘。', { ms: 3000 });
    }
  }

  function applyLive2DMood(mood, force) {
    if (!L2D.ready || !L2D.motion) return;
    if (!force && L2D.lastAppliedMood === mood) return;
    L2D.lastAppliedMood = mood;

    const directExprs = ['laugh', 'squeeze', 'smile', 'sleepy', 'focus', 'shy', 'surprised', 'unimpressed', 'smug', 'relieved', 'wink'];
    if (directExprs.includes(mood)) {
      clearL2DChoreo();
      L2D.motion.setLoop('Idle');
      L2D.motion.playExpression(mood);
      L2D.lastExpr = mood;
      return;
    }

    if (mood === 'nap') {
      L2D.motion.setLoop('Idle');
      L2D.motion.playExpression('sleepy');
      L2D.lastExpr = 'sleepy';
    } else if (mood === 'alert') {
      L2D.motion.setLoop('Listening');
      L2D.motion.playExpression('focus');
      L2D.lastExpr = 'focus';
    } else if (mood === 'flower') {
      L2D.motion.setLoop('Idle');
      if (L2D.hasPoseWave && L2D.model?.motions?.Wave) {
        playL2DWave('laugh');
      } else {
        L2D.motion.playExpression('laugh');
        L2D.motion.playMotion('Bounce', 0);
        if (L2D.hasArms) { L2D.waveStartMs = performance.now(); L2D.waveSide = 'both'; }
        L2D.lastExpr = 'laugh';
      }
    } else if (mood === 'cuddle') {
      L2D.motion.setLoop('Idle');
      L2D.motion.playExpression('relieved');
      L2D.motion.playMotion('Nod', 0);
      L2D.lastExpr = 'relieved';
    } else if (mood === 'snapshot') {
      L2D.motion.setLoop('Idle');
      L2D.motion.playExpression('surprised');
      L2D.motion.playMotion('Nod', 0);
      L2D.lastExpr = 'surprised';
    } else if (mood === 'drag') {
      L2D.motion.setLoop('Idle');
      L2D.motion.playExpression('surprised');
      L2D.lastExpr = 'surprised';
    } else {
      L2D.motion.setLoop('Idle');
      if (L2D.lastExpr) {
        L2D.motion.stopExpression();
        L2D.lastExpr = '';
      }
    }
  }

  function syncVisualMode() {
    if (!H.img || !H.canvas) return;
    const isL2D = S.skin === 'anko-live2d';
    H.img.style.display = isL2D ? 'none' : 'block';
    H.canvas.style.display = isL2D ? 'block' : 'none';
    if (isL2D) {
      if (!L2D.ready) ensureLive2DReady();
      else {
        applyLive2DCamera();
        startLive2DLoop();
      }
    } else {
      stopLive2DLoop();
    }
  }

  function seedStaticAssetsSync() {
    if (!CAP.staticAssetsOnly) return false;
    if (STATIC_ASSETS && STATIC_ASSETS.valid && STATIC_ASSETS.packs && Object.keys(STATIC_ASSETS.packs).length) {
      S.availablePacks = STATIC_ASSETS.packs;
      const hasStaticRt = !!(window.IkiLive2D && window.IkiLive2D.IkiPlayer && window.IkiLive2D.loadIkiModel);
      S.live2dAvailable = hasStaticRt && isAllowedStaticLive2D('anko.iki');
      if (S.skin === 'anko-live2d' && !S.live2dAvailable) S.skin = 'anko';
      else if (S.skin !== 'pill' && S.skin !== 'anko-live2d' && !S.availablePacks[S.skin]) S.skin = 'anko';
      return true;
    }
    // B3 / B8: Static asset handshake unavailable -> fail cleanly to minimal pill, NEVER fall back to loopback!
    S.availablePacks = {};
    S.live2dAvailable = false;
    S.skin = 'pill';
    return false;
  }

  async function fetchManifest() {
    if (CAP.staticAssetsOnly || !CAP.loopback) {
      seedStaticAssetsSync();
      syncVisualMode();
      applyPos();
      applyMood(true);
      return;
    }
    const urls = Array.from(new Set([assetBase(), getBridgeBase()]));
    for (const base of urls) {
      try {
        const r = await fetch(`${base}/v1/assets/sprites/manifest`, { cache: 'no-store' });
        if (!r.ok) continue;
        const d = await r.json();
        if (d && d.ok && d.packs && Object.keys(d.packs).length) {
          if (base !== assetBase()) window.__EM_ASSET_BASE__ = base;
          S.availablePacks = d.packs;
          const l2dList = Array.isArray(d.live2d) ? d.live2d : [];
          // F08 / F35: 仅校验静态内置运行库 + manifest 中的 anko.iki 数据文件，不再发 Range 请求拉取大模型
          const hasStaticRt = !!(window.IkiLive2D && window.IkiLive2D.IkiPlayer && window.IkiLive2D.loadIkiModel);
          S.live2dAvailable = hasStaticRt && l2dList.includes('anko.iki');
          if (S.skin === 'anko-live2d' && !S.live2dAvailable) S.skin = 'anko';
          else if (S.skin !== 'pill' && S.skin !== 'anko-live2d' && !S.availablePacks[S.skin]) S.skin = 'anko';
          syncVisualMode();
          applyPos();
          applyMood(true);
          return;
        }
      } catch (_) {}
    }
  }

  function showBubble(text, opts) {
    if (!H.bubble || !S.started) return;
    if (H.bubbleTimer) { clearTimeout(H.bubbleTimer); H.bubbleTimer = 0; }
    const o = opts || {};
    H.bubble.textContent = text;
    H.bubble.classList.toggle('act', typeof o.onClick === 'function');
    H.bubble.onclick = typeof o.onClick === 'function'
      ? (ev) => { ev.stopPropagation(); hideBubble(); o.onClick(); }
      : null;
    H.bubble.classList.add('on');
    if (S.skin === 'anko-live2d' && L2D.ready) {
      L2D.talkSeed = Math.random() * 100;
      L2D.talkUntil = performance.now() + Math.min(3200, Math.max(900, String(text || '').length * 105));
    }
    const ms = o.ms || 3400;
    if (ms > 0) {
      H.bubbleTimer = setTimeout(hideBubble, ms);
    }
  }

  function hideBubble() {
    if (H.bubbleTimer) { clearTimeout(H.bubbleTimer); H.bubbleTimer = 0; }
    if (H.bubble) { H.bubble.classList.remove('on', 'act'); H.bubble.onclick = null; }
  }

  function applyPos() {
    if (!H.wrap) return;
    const box = getBoxSize();
    H.wrap.style.width = box.w + 'px';
    H.wrap.style.height = box.h + 'px';
    if (S.pos) {
      const x = Math.max(8, Math.min(Math.max(8, window.innerWidth - box.w - 8), Math.round(S.pos.x)));
      const y = Math.max(8, Math.min(Math.max(8, window.innerHeight - box.h - 8), Math.round(S.pos.y)));
      H.wrap.style.left = x + 'px';
      H.wrap.style.top = y + 'px';
      H.wrap.style.bottom = 'auto';
      H.wrap.style.right = 'auto';
    } else {
      const pg = pageName();
      const is2d = (pg === 'editor2d' || pg === '2dStudio');
      const leftPx = is2d ? 70 : 18;
      H.wrap.style.left = leftPx + 'px';
      H.wrap.style.top = 'auto';
      H.wrap.style.bottom = is2d ? '68px' : ((pg === 'home' || pg === 'recents') ? '58px' : '16px');
      H.wrap.style.right = 'auto';
    }
    if (S.skin === 'anko-live2d' && L2D.ready) {
      applyLive2DCamera();
      L2D.player.renderFrame();
    }
  }

  function computeAutoMood() {
    const now = Date.now();
    if (S.isDragging) return 'drag';
    if (S.manualMood) return S.manualMood;
    const cfBusy = !!(window.__EM_CRAFT_FORGE && __EM_CRAFT_FORGE.state && __EM_CRAFT_FORGE.state.busy);
    const enBusy = !!(window.__EM_ENHANCE && __EM_ENHANCE.state && __EM_ENHANCE.state.busy);
    if (cfBusy || enBusy) {
      if (!S.wasBusy) {
        S.wasBusy = true;
        showBubble(cfBusy ? '…在雕 3D 浮雕了，别急。' : '…超清洗图中，稍等。', { ms: 4200 });
      }
      return 'alert';
    }
    if (S.wasBusy) {
      S.wasBusy = false;
      S.celebrateUntil = now + 5200;
      showBubble('…好了。去看看成品吧。', { ms: 4500 });
      return 'flower';
    }
    if (now < S.celebrateUntil) return 'flower';

    const sv = window.__EM_SNAP_VAULT && __EM_SNAP_VAULT.state;
    const svLast = sv && (sv.lastMeta || sv.lastTemp);
    if (sv && svLast && sv.lastCanceledAt && sv.lastCanceledAt > S.dismissedCancelAt && (now - sv.lastCanceledAt < 180000)) {
      if (S.curMood !== 'snapshot') {
        const hTxt = svLast.heightMm != null ? ` ${svLast.heightMm}mm` : '';
        showBubble(`…停印了？刚才${hTxt}快照我留着，点我恢复`, {
          ms: 14000,
          onClick: () => {
            S.dismissedCancelAt = sv.lastCanceledAt;
            if (window.__EM_SNAP_VAULT && typeof __EM_SNAP_VAULT.restoreLastTempSnapshot === 'function') {
              __EM_SNAP_VAULT.restoreLastTempSnapshot();
            }
          },
        });
      }
      return 'snapshot';
    }

    if (now < S.cuddleUntil) return 'cuddle';
    const snapOpen = !!(window.__EM_SNAP && __EM_SNAP.state && __EM_SNAP.state.open);
    if (snapOpen) return 'cuddle';
    if (now - S.lastActivityAt > 90000) return 'nap';
    return 'idle';
  }

  function applyMood(force) {
    if (!S.started) return;
    const next = computeAutoMood();
    if (S.skin === 'anko-live2d') {
      S.curMood = next;
      if (L2D.ready) applyLive2DMood(next, force);
      else ensureLive2DReady();
      return;
    }
    if (!H.img) return;
    const nextUrl = pickSpriteFile(S.skin, next);
    if (!force && S.curMood === next && H.img.dataset.url === nextUrl) return;
    S.curMood = next;
    H.img.dataset.url = nextUrl;
    H.img.src = nextUrl;
    H.wrap.classList.remove('pop');
    void H.wrap.offsetWidth;
    H.wrap.classList.add('pop');
  }

  function isMascotHidden() {
    const pg = pageName();
    return (pg === 'login') || (document.documentElement.dataset.emFocus === '1') || (S.skin === 'pill');
  }

  function replacesFab() {
    if (!S.started || S.skin === 'pill' || isMascotHidden()) return false;
    if (S.skin === 'anko-live2d') return !S.live2dBroken;
    return !S.spriteBroken;
  }

  function syncVisibility() {
    if (!H.root || !H.wrap) return;
    const hidden = isMascotHidden();
    H.root.style.display = hidden ? 'none' : '';
    if (!hidden && !S.pos) applyPos();
    if (S.skin === 'anko-live2d') {
      if (hidden || document.hidden) stopLive2DLoop();
      else if (L2D.ready) startLive2DLoop();
    }
  }

  function closeMenu() {
    S.menuOpen = false;
    if (H.menu) H.menu.classList.remove('on');
    if (H.root) H.root.style.zIndex = '2147482995';
  }

  function openMenu() {
    if (!H.menu || !H.wrap) return;
    renderMenu();
    if (H.root) H.root.style.zIndex = '2147483190';
    const r = H.wrap.getBoundingClientRect();
    const mw = H.menu.offsetWidth || 238;
    const mh = Math.min(window.innerHeight - 16, H.menu.offsetHeight || 480);
    const mx = (r.right + mw + 12 < window.innerWidth) ? (r.right + 8) : Math.max(8, r.left - mw - 8);
    const my = Math.max(8, Math.min(window.innerHeight - mh - 8, r.bottom - mh));
    H.menu.style.left = Math.round(mx) + 'px';
    H.menu.style.top = Math.round(my) + 'px';
    H.menu.classList.add('on');
    S.menuOpen = true;
  }

  function renderMenu() {
    if (!H.menu) return;
    const hasEbo = !!(S.availablePacks.ebo && S.availablePacks.ebo.length);
    const hasSsr = !!(S.availablePacks['anko-ssr'] && S.availablePacks['anko-ssr'].length);
    const hasL2D = !!S.live2dAvailable;
    const mBtn = (id, label) => `<button type="button" class="mb-chip${S.manualMood === id ? ' on' : ''}" data-mood="${id}">${label}</button>`;
    const sBtn = (px, label) => `<button type="button" class="mb-chip${S.size === px ? ' on' : ''}" data-sz="${px}">${label}</button>`;
    const pg = pageName();
    const is2d = (pg === 'editor2d' || pg === '2dStudio');
    const c5 = window.EM505 || window.__EM505__;
    const flowOn = !(c5 && c5.flowBar && typeof c5.flowBar.isEnabled === 'function' && !c5.flowBar.isEnabled());

    const moodChipsHtml = S.skin === 'anko-live2d'
      ? `<div class="mb-chips">${mBtn('', '自动')}${mBtn('laugh', '^ ^ 弯眼')}${mBtn('squeeze', '> < 挤眼')}${mBtn('smile', '微笑')}${mBtn('sleepy', '犯困')}${mBtn('focus', '盯梢')}${mBtn('shy', '害羞')}${mBtn('wink', '眨眼')}</div>` +
        `<div class="mb-lbl">Live2D 动作表演</div>` +
        `<div class="mb-chips">` +
        `<button type="button" class="mb-chip" data-l2dact="wave">举手挥手</button>` +
        `<button type="button" class="mb-chip" data-l2dact="showcase">动捕秀</button>` +
        `<button type="button" class="mb-chip" data-l2dact="tilt">歪头</button>` +
        `<button type="button" class="mb-chip${L2D.ready && L2D.motion && L2D.motion.activeLoop() === 'OrganicLive' ? ' on' : ''}" data-l2dact="organic">动捕待机</button>` +
        `</div>` +
        `<div class="mb-lbl">Live2D 镜头与身体灵活度</div>` +
        `<div class="mb-chips">` +
        `<button type="button" class="mb-chip${S.l2dView === 'full' ? ' on' : ''}" data-l2dview="full">全身</button>` +
        `<button type="button" class="mb-chip${S.l2dView === 'bust' ? ' on' : ''}" data-l2dview="bust">半身</button>` +
        `<button type="button" class="mb-chip${S.l2dFeel === 'calm' ? ' on' : ''}" data-l2dfeel="calm">沉静</button>` +
        `<button type="button" class="mb-chip${S.l2dFeel === 'lively' ? ' on' : ''}" data-l2dfeel="lively">灵动</button>` +
        `<button type="button" class="mb-chip${S.l2dFeel === 'bouncy' ? ' on' : ''}" data-l2dfeel="bouncy">活泼</button>` +
        `</div>`
      : (S.skin === 'anko-ssr'
        ? `<div class="mb-chips">${mBtn('', '自动')}${mBtn('idle', '抱E宝立绘')}${mBtn('flower', '正面立姿')}${mBtn('alert', '侧身立姿')}</div>`
        : `<div class="mb-chips">${mBtn('', '自动')}${mBtn('idle', '待机')}${mBtn('cuddle', '抱E宝')}${mBtn('nap', '打盹')}${mBtn('drag', '拎起')}${mBtn('snapshot', '递快照')}${mBtn('flower', '递小花')}${mBtn('alert', '戳绿灯')}</div>`);

    H.menu.innerHTML =
      `<div class="mb-mt">安可 · 桌面小助手</div>` +
      `<button type="button" class="mb-mi" data-act="console">打开插件总控台</button>` +
      (is2d
        ? `<div class="mb-sep"></div>` +
          `<div class="mb-lbl">画布快捷直达</div>` +
          `<button type="button" class="mb-mi" data-act="align">精准对齐</button>` +
          `<button type="button" class="mb-mi" data-act="vault">快照复用 / 停印救回</button>` +
          `<button type="button" class="mb-mi" data-act="bg">背景替换（切换预览背景）</button>` +
          `<button type="button" class="mb-mi" data-act="flow">${flowOn ? '隐藏画布随手流程条' : '开启画布随手流程条'}</button>`
        : '') +
      `<button type="button" class="mb-mi" data-act="guide">打开 30 秒新手指南</button>` +
      `<div class="mb-sep"></div>` +
      `<div class="mb-lbl">${S.skin === 'anko-live2d' ? 'Live2D 表情（点自动恢复智能联动）' : '动作预览（点自动恢复智能联动）'}</div>` +
      moodChipsHtml +
      `<div class="mb-lbl">尺寸</div>` +
      `<div class="mb-chips">${sBtn(84, '小')}${sBtn(108, '标准')}${sBtn(148, '大')}${sBtn(192, '特大')}</div>` +
      `<div class="mb-lbl">入口外观（替代悬浮「插件」按钮）</div>` +
      `<div class="mb-chips">` +
      `<button type="button" class="mb-chip${S.skin === 'anko' ? ' on' : ''}" data-skin="anko">安可Q版</button>` +
      `<button type="button" class="mb-chip${S.skin === 'anko-live2d' ? ' on' : ''}" data-skin="anko-live2d" ${hasL2D ? '' : 'disabled title="Live2D 模型未就绪"'}>安可·Live2D</button>` +
      `<button type="button" class="mb-chip${S.skin === 'anko-ssr' ? ' on' : ''}" data-skin="anko-ssr" ${hasSsr ? '' : 'disabled title="立绘素材未就绪"'}>安可·立绘</button>` +
      `<button type="button" class="mb-chip${S.skin === 'ebo' ? ' on' : ''}" data-skin="ebo" ${hasEbo ? '' : 'disabled title="E宝 素材未就绪"'}>E宝</button>` +
      `<button type="button" class="mb-chip${S.skin === 'pill' ? ' on' : ''}" data-skin="pill" title="隐藏立绘，改为极简「插件」小胶囊（右键胶囊或总控台可随时切回）">极简按钮</button>` +
      `</div>` +
      `<div class="mb-sep"></div>` +
      `<button type="button" class="mb-mi" data-act="reset">归位到默认角落</button>` +
      `<button type="button" class="mb-mi danger" data-act="hide">先去休息（关闭小助手）</button>`;

    H.menu.querySelectorAll('[data-mood]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        S.manualMood = b.dataset.mood || '';
        applyMood(true);
        renderMenu();
      };
    });
    H.menu.querySelectorAll('[data-l2dact]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        if (!L2D.ready || !L2D.motion) return;
        const a = b.dataset.l2dact;
        if (a === 'wave') {
          playL2DWave('laugh');
          showBubble('…早安，今天准备印点什么？', { ms: 2600 });
          closeMenu();
        } else if (a === 'showcase') {
          playL2DShowcase();
          showBubble('…实拍级动捕连贯表演中。', { ms: 4600 });
          closeMenu();
        } else if (a === 'tilt') {
          clearL2DChoreo();
          L2D.motion.playMotion(L2D.model?.motions?.CuriousTilt ? 'CuriousTilt' : 'Tilt', 0);
          closeMenu();
        } else if (a === 'organic') {
          const nextLoop = L2D.motion.activeLoop() === 'OrganicLive' ? 'Idle' : 'OrganicLive';
          L2D.motion.setLoop(nextLoop);
          showBubble(nextLoop === 'OrganicLive' ? '…已切到视频动捕呼吸待机。' : '…已切回默认自然待机。', { ms: 2000 });
          renderMenu();
        }
      };
    });
    H.menu.querySelectorAll('[data-l2dview]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        S.l2dView = b.dataset.l2dview === 'bust' ? 'bust' : 'full';
        saveCfg();
        applyPos();
        renderMenu();
      };
    });
    H.menu.querySelectorAll('[data-l2dfeel]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        const fk = b.dataset.l2dfeel;
        if (!FEEL_PRESETS[fk]) return;
        S.l2dFeel = fk;
        saveCfg();
        // Immediate tactile spring preview so user feels the new agility right away!
        const ag = FEEL_PRESETS[fk].agility;
        L2D.spBodyZ.v += 16 * ag;
        L2D.spHeadZ.v -= 22 * ag;
        if (L2D.hasArms) { L2D.spArmL.v += 28 * ag; L2D.spArmR.v += 28 * ag; }
        renderMenu();
      };
    });
    H.menu.querySelectorAll('[data-sz]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        S.size = normalizeSize(b.dataset.sz);
        saveCfg();
        applyPos();
        renderMenu();
      };
    });
    H.menu.querySelectorAll('[data-skin]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        if (b.disabled) return;
        S.skin = b.dataset.skin;
        S.manualMood = '';
        saveCfg();
        syncVisualMode();
        applyPos();
        syncVisibility();
        if (S.skin === 'pill') {
          closeMenu();
          EM.toast && EM.toast('已切换为极简「插件」入口按钮（右键按钮或点总控台可切回安可/E宝）', 2400);
        } else {
          applyMood(true);
          renderMenu();
          if (S.skin === 'anko-live2d') showBubble('…Live2D 独立双臂与全身物理已就绪。', { ms: 2800 });
        }
      };
    });
    H.menu.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = (ev) => {
        ev.stopPropagation();
        const act = b.dataset.act;
        closeMenu();
        if (act === 'console') EM.panel && EM.panel.toggle();
        else if (act === 'align') { const sp = window.__EM_SNAP || EM.snap; if (sp && sp.open) sp.open(); }
        else if (act === 'vault') { if (window.__EM_SNAP_VAULT && window.__EM_SNAP_VAULT.open) window.__EM_SNAP_VAULT.open(); }
        else if (act === 'bg') { if (window.__EM_CANVAS_BG && window.__EM_CANVAS_BG.cycleMode) window.__EM_CANVAS_BG.cycleMode(); }
        else if (act === 'flow') {
          const c5 = window.EM505 || window.__EM505__;
          if (c5 && c5.flowBar && c5.flowBar.setEnabled) {
            const next = !c5.flowBar.isEnabled();
            c5.flowBar.setEnabled(next);
            showBubble(next ? '…随手流程条已开。' : '…随手流程条收起了。', { ms: 1800 });
          }
        }
        else if (act === 'guide') EM.panel && EM.panel.openGuide && EM.panel.openGuide('start');
        else if (act === 'reset') { S.pos = null; saveCfg(); applyPos(); showBubble('…回原位了。', { ms: 1800 }); }
        else if (act === 'hide') { EM.setEnabled && EM.setEnabled(PLUGIN_ID, false); }
      };
    });
  }

  function onActivity() {
    S.lastActivityAt = Date.now();
    if (S.curMood === 'nap' && !S.manualMood) applyMood(false);
  }
  function onDocPointerDown(ev) {
    if (!S.menuOpen) return;
    const path = ev.composedPath ? ev.composedPath() : [];
    if (!path.includes(H.menu)) closeMenu();
  }
  function onGlobalPointerMove(ev) {
    if (!S.started || S.skin !== 'anko-live2d' || !L2D.ready || !H.wrap) return;
    const r = H.wrap.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const headX = r.left + r.width * 0.5;
    const headY = r.top + r.height * (S.l2dView === 'bust' ? 0.34 : 0.24);
    const nx = Math.max(-1, Math.min(1, (ev.clientX - headX) / 420));
    const ny = Math.max(-1, Math.min(1, -(ev.clientY - headY) / 360));
    L2D.gazeX = nx;
    L2D.gazeY = ny;
    L2D.gazeActive = true;
    L2D.gazeUntil = performance.now() + 4500;
  }
  function onVisibilityChange() {
    syncVisibility();
  }
  function onResize() { applyPos(); }

  function mount() {
    if (H.root && H.root.isConnected) return;
    const old = document.getElementById(HOST_ID);
    if (old) old.remove();
    const root = document.createElement('div');
    root.id = HOST_ID;
    root.setAttribute('data-em-pages', 'home,localIndex,recents,editor2d,2dStudio,height');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147482995';
    const sh = root.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>
      :host{all:initial;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
      .mb-wrap{position:fixed;pointer-events:auto;cursor:grab;user-select:none;touch-action:none;
        display:flex;align-items:flex-end;justify-content:center;transition:transform .16s ease}
      .mb-wrap:hover{transform:translateY(-2px)}
      .mb-wrap.drag{cursor:grabbing;transition:none}
      .mb-wrap.drag .mb-img,.mb-wrap.drag .mb-l2d{transform-origin:50% 10%;filter:drop-shadow(0 12px 18px rgba(15,23,42,.24))}
      .mb-wrap.pop .mb-img{animation:mb-pop .24s ease}
      .mb-wrap.land .mb-img,.mb-wrap.land .mb-l2d{transform-origin:50% 94%;animation:mb-land .38s cubic-bezier(.22,1,.36,1)}
      @keyframes mb-pop{0%{transform:scale(.93)}55%{transform:scale(1.03)}100%{transform:scale(1)}}
      @keyframes mb-land{0%{transform:scale(1.10,.87) translateY(3px)}45%{transform:scale(.96,1.05) translateY(-2px)}75%{transform:scale(1.02,.98) translateY(0)}100%{transform:scale(1,1) translateY(0)}}
      .mb-img{width:100%;height:100%;object-fit:contain;display:block;pointer-events:none;
        filter:drop-shadow(0 4px 10px rgba(15,23,42,.16))}
      .mb-l2d{width:100%;height:100%;display:none;pointer-events:none;
        filter:drop-shadow(0 5px 12px rgba(15,23,42,.18))}
      .mb-bubble{position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%) translateY(6px);
        max-width:220px;width:max-content;padding:6px 10px;border-radius:10px;
        background:rgba(255,255,255,.97);border:1px solid #e5e7eb;color:#1f2329;
        font:500 11.5px/1.4 "Microsoft YaHei",sans-serif;box-shadow:0 6px 20px rgba(15,23,42,.14);
        opacity:0;pointer-events:none;transition:opacity .18s,transform .18s;white-space:normal;text-align:center}
      .mb-bubble::after{content:"";position:absolute;top:100%;left:50%;transform:translateX(-50%);
        border:5px solid transparent;border-top-color:#fff}
      .mb-bubble.on{opacity:1;transform:translateX(-50%) translateY(0)}
      .mb-bubble.act{pointer-events:auto;cursor:pointer;border-color:#86efac;background:#f0fdf4;color:#166534;font-weight:600}
      .mb-bubble.act::after{border-top-color:#f0fdf4}
      .mb-menu{position:fixed;width:238px;max-height:calc(100vh - 16px);overflow-y:auto;padding:6px;border-radius:11px;background:#fff;
        border:1px solid #e5e7eb;box-shadow:0 12px 32px rgba(15,23,42,.22);
        pointer-events:none;opacity:0;transform:scale(.96);transition:opacity .12s,transform .12s;z-index:10}
      .mb-menu.on{opacity:1;transform:scale(1);pointer-events:auto}
      .mb-mt{padding:4px 6px 5px;font:700 11.5px/1 "Microsoft YaHei",sans-serif;color:#111827}
      .mb-mi{width:100%;text-align:left;border:none;background:transparent;padding:5px 7px;border-radius:6px;
        font:500 11.5px/1.2 "Microsoft YaHei",sans-serif;color:#374151;cursor:pointer;display:block}
      .mb-mi:hover{background:#f3f4f6;color:#111827}
      .mb-mi.danger:hover{background:#fef2f2;color:#dc2626}
      .mb-sep{height:1px;background:#f1f5f9;margin:4px 2px}
      .mb-lbl{padding:3px 6px 2px;font:600 10px/1 "Microsoft YaHei",sans-serif;color:#94a3b8}
      .mb-chips{display:flex;flex-wrap:wrap;gap:4px;padding:2px 4px 4px}
      .mb-chip{border:1px solid #e5e7eb;background:#f8fafc;color:#475569;border-radius:6px;
        padding:3px 6px;font:500 10.5px/1.1 "Microsoft YaHei",sans-serif;cursor:pointer}
      .mb-chip:hover:not(:disabled){border-color:#16a34a;color:#15803d}
      .mb-chip.on{background:#111827;border-color:#111827;color:#fff}
      .mb-chip:disabled{opacity:.42;cursor:not-allowed}
    </style>
    <div class="mb-wrap" id="mb-wrap" title="安可 · 单击开总控台 · 右键换外观/灵活度/大小 · 拖动移位 · 双击归位">
      <div class="mb-bubble" id="mb-bubble"></div>
      <img class="mb-img" id="mb-img" alt="Anko" draggable="false" />
      <canvas class="mb-l2d" id="mb-l2d"></canvas>
    </div>
    <div class="mb-menu" id="mb-menu"></div>`;

    document.body.appendChild(root);
    H.root = root;
    H.shadow = sh;
    H.wrap = sh.getElementById('mb-wrap');
    H.img = sh.getElementById('mb-img');
    H.canvas = sh.getElementById('mb-l2d');
    H.bubble = sh.getElementById('mb-bubble');
    H.menu = sh.getElementById('mb-menu');

    H.img.onerror = () => {
      if (S.skin === 'anko-live2d') return;
      if (H.img && !H.img.dataset.retried) {
        H.img.dataset.retried = '1';
        setTimeout(() => { if (S.started) applyMood(true); }, 3000);
      } else {
        S.spriteBroken = true;
        if (H.wrap) H.wrap.style.visibility = 'hidden';
      }
    };
    H.img.onload = () => {
      S.spriteBroken = false;
      if (H.img) delete H.img.dataset.retried;
      if (H.wrap) H.wrap.style.visibility = '';
    };

    let drag = null;
    let swayAngle = 0, swayVel = 0, swayRaf = 0;
    function stopSway() {
      if (swayRaf) { cancelAnimationFrame(swayRaf); swayRaf = 0; }
      swayAngle = 0; swayVel = 0;
      if (H.img) H.img.style.transform = '';
    }
    function tickSway() {
      if (!drag || !drag.moved || !S.started) { stopSway(); return; }
      if (S.skin === 'anko-live2d') {
        L2D.dragVx = drag.vx;
        drag.vx *= 0.78;
        swayRaf = requestAnimationFrame(tickSway);
        return;
      }
      const maxTilt = S.skin === 'anko-ssr' ? 12 : 24;
      const target = Math.max(-maxTilt, Math.min(maxTilt, -drag.vx * (S.skin === 'anko-ssr' ? 0.55 : 0.85)));
      drag.vx *= 0.72;
      const k = 0.16, damp = 0.78;
      swayVel = (swayVel + (target - swayAngle) * k) * damp;
      swayAngle += swayVel;
      if (H.img) {
        const stretchY = 1 + Math.min(0.05, Math.abs(swayAngle) * 0.0018);
        const stretchX = 1 / Math.sqrt(stretchY);
        H.img.style.transform = `rotate(${swayAngle.toFixed(2)}deg) scale(${stretchX.toFixed(3)},${stretchY.toFixed(3)})`;
      }
      swayRaf = requestAnimationFrame(tickSway);
    }

    H.wrap.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (ev.target === H.bubble) return;
      closeMenu();
      const r = H.wrap.getBoundingClientRect();
      drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, lx: ev.clientX, ox: r.left, oy: r.top, vx: 0, moved: false };
      try { H.wrap.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    H.wrap.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
      const stepX = ev.clientX - drag.lx;
      drag.lx = ev.clientX;
      if (!drag.moved && dx * dx + dy * dy < 20) return;
      if (!drag.moved) {
        drag.moved = true;
        S.isDragging = true;
        H.wrap.classList.remove('land', 'pop');
        H.wrap.classList.add('drag');
        applyMood(true);
        if (!swayRaf) swayRaf = requestAnimationFrame(tickSway);
      }
      drag.vx = drag.vx * 0.45 + stepX * 0.55;
      const box = getBoxSize();
      const x = Math.max(8, Math.min(Math.max(8, window.innerWidth - box.w - 8), Math.round(drag.ox + dx)));
      const y = Math.max(8, Math.min(Math.max(8, window.innerHeight - box.h - 8), Math.round(drag.oy + dy)));
      H.wrap.style.left = x + 'px';
      H.wrap.style.top = y + 'px';
      H.wrap.style.bottom = 'auto';
      H.wrap.style.right = 'auto';
    });
    function endDrag(ev) {
      if (!drag || (ev && ev.pointerId !== drag.id)) return;
      const moved = drag.moved;
      try { if (H.wrap.hasPointerCapture(drag.id)) H.wrap.releasePointerCapture(drag.id); } catch (_) {}
      drag = null;
      S.isDragging = false;
      stopSway();
      H.wrap.classList.remove('drag');
      if (moved) {
        const r = H.wrap.getBoundingClientRect();
        S.pos = { x: Math.round(r.left), y: Math.round(r.top) };
        saveCfg();
        applyMood(true);
        H.wrap.classList.remove('pop', 'land');
        void H.wrap.offsetWidth;
        H.wrap.classList.add('land');
        if (S.skin === 'anko-live2d' && L2D.ready) {
          // Elastic landing bounce on body & arms!
          L2D.spBodyY.v -= 22;
          if (L2D.hasArms) { L2D.spArmL.v += 24; L2D.spArmR.v += 24; }
        }
        const dropLines = S.skin === 'ebo'
          ? ['咔哒，放稳了。', '底板水平已校准。', '别晃，白墨要起泡啦。']
          : ['…领子要拉松了。', '…放下来了。', '…别晃，有点晕。'];
        showBubble(dropLines[Math.floor(Math.random() * dropLines.length)], { ms: 2000 });
      } else {
        const wasOpen = !!(EM.panel && EM.panel.isOpen && EM.panel.isOpen());
        if (EM.panel && EM.panel.toggle) EM.panel.toggle();
        if (S.skin === 'anko-live2d' && L2D.ready && L2D.player && L2D.motion && ev) {
          const r = H.canvas.getBoundingClientRect();
          const hit = L2D.player.hitTest(ev.clientX - r.left, ev.clientY - r.top);
          if (hit === 'ahoge') {
            clearL2DChoreo();
            L2D.motion.playMotion('Flinch', 0);
            L2D.motion.playExpression('squeeze');
            L2D.lastExpr = 'squeeze';
            L2D.spHeadZ.v += (Math.random() < 0.5 ? 1 : -1) * 58;
            showBubble(wasOpen ? '…别拽呆毛，收起了。' : '…别拽呆毛，总控台给你开了。', { ms: 2600 });
            return;
          }
          if (hit === 'hair_front' || hit === 'hair_back') {
            clearL2DChoreo();
            L2D.motion.playMotion('Nod', 0);
            L2D.motion.playExpression('laugh');
            L2D.lastExpr = 'laugh';
            if (!wasOpen) showBubble('…摸头可以，今天准备印什么？', { ms: 2600 });
            return;
          }
          if (hit && /^(arm|forearm|forearm_pose|elbow)_([LR])/.test(hit)) {
            if (hit.endsWith('_L') && L2D.hasPoseWave && L2D.model?.motions?.Wave) {
              playL2DWave(Math.random() < 0.35 ? 'squeeze' : 'laugh');
            } else {
              L2D.waveStartMs = performance.now();
              L2D.waveSide = hit.endsWith('_L') ? 'L' : 'R';
              L2D.motion.playExpression('smile');
            }
            if (!wasOpen) showBubble('…拉袖子干嘛，总控台开了。', { ms: 2600 });
            return;
          }
          if (hit && /^(face|eye_|eyes_|iris_|lash_|brow_|nose|mouth)/.test(hit)) {
            clearL2DChoreo();
            L2D.motion.playMotion(L2D.model?.motions?.CuriousTilt ? 'CuriousTilt' : 'Wink', 0);
            L2D.motion.playExpression('squeeze');
            L2D.lastExpr = 'squeeze';
            if (!wasOpen) showBubble('…戳我干嘛，总控台在这里。', { ms: 2600 });
            return;
          }
        }
        if (!wasOpen) {
          S.cuddleUntil = Date.now() + 4500;
          applyMood(true);
          const lines = S.skin === 'ebo'
            ? ['总控台已就绪！', '今天打 5mm 大浮雕吗？', '白墨已晃匀~']
            : ['…总控台开了。', '…今天印什么。', '…要调哪个开关。', '…E宝待命中。'];
          showBubble(lines[Math.floor(Math.random() * lines.length)], { ms: 2400 });
        }
      }
    }
    H.wrap.addEventListener('pointerup', endDrag);
    H.wrap.addEventListener('pointercancel', endDrag);
    H.wrap.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      S.pos = null;
      saveCfg();
      applyPos();
      showBubble('…回原位了。', { ms: 1800 });
    });
    H.wrap.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (S.menuOpen) closeMenu(); else openMenu();
    });

    syncVisualMode();
    applyPos();
    syncVisibility();
    applyMood(true);
  }

  function openAction() {
    if (!S.started) return;
    const order = ['anko'];
    if (S.live2dAvailable) order.push('anko-live2d');
    if (S.availablePacks['anko-ssr'] && S.availablePacks['anko-ssr'].length) order.push('anko-ssr');
    if (S.availablePacks.ebo && S.availablePacks.ebo.length) order.push('ebo');
    order.push('pill');
    S.skin = order[(order.indexOf(S.skin) + 1) % order.length];
    S.manualMood = '';
    saveCfg();
    if (!H.root || !H.root.isConnected) mount();
    syncVisualMode();
    applyPos();
    syncVisibility();
    if (S.skin === 'pill') {
      EM.toast && EM.toast('入口样式已切换：极简「插件」按钮', 2000);
    } else {
      S.cuddleUntil = Date.now() + 3600;
      applyMood(true);
      const msg = S.skin === 'ebo'
        ? 'E宝接班！单击我开总控台~'
        : (S.skin === 'anko-live2d'
          ? '…Live2D 独立双臂与全身物理已唤醒。'
          : (S.skin === 'anko-ssr' ? '…全画幅立绘形态已切换，右键可调尺寸。' : '…安可Q版回来了。右键换外观/大小。'));
      showBubble(msg, { ms: 2600 });
    }
  }

  function start() {
    if (S.started) return;
    S.started = true;
    S.lastActivityAt = Date.now();
    // B8: Seed static asset manifest synchronously BEFORE mount() so initial render has valid URLs / pill fallback!
    if (CAP.staticAssetsOnly) seedStaticAssetsSync();
    mount();
    if (!CAP.staticAssetsOnly) fetchManifest();
    window.addEventListener('pointerdown', onActivity, true);
    window.addEventListener('keydown', onActivity, true);
    window.addEventListener('pointerdown', onDocPointerDown, true);
    window.addEventListener('pointermove', onGlobalPointerMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', onResize);
    H.timer = setInterval(() => {
      if (!S.started) return;
      if (!H.root || !H.root.isConnected) mount();
      syncVisibility();
      applyMood(false);
    }, 1200);
  }

  function stop() {
    S.started = false;
    destroyLive2D();
    if (H.timer) { clearInterval(H.timer); H.timer = 0; }
    if (H.bubbleTimer) { clearTimeout(H.bubbleTimer); H.bubbleTimer = 0; }
    window.removeEventListener('pointerdown', onActivity, true);
    window.removeEventListener('keydown', onActivity, true);
    window.removeEventListener('pointerdown', onDocPointerDown, true);
    window.removeEventListener('pointermove', onGlobalPointerMove);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onResize);
    if (H.root) { H.root.remove(); H.root = H.shadow = H.wrap = H.img = H.canvas = H.bubble = H.menu = null; }
  }

  window.__EM_MASCOT = {
    version: VERSION, state: S,
    replacesFab,
    getBoxSize,
    setSkin: (sk) => {
      S.skin = VALID_SKINS.includes(sk) ? sk : 'anko';
      S.manualMood = '';
      saveCfg();
      syncVisualMode();
      applyPos();
      syncVisibility();
      if (S.skin !== 'pill') applyMood(true);
    },
    setLive2DView: (v) => {
      S.l2dView = v === 'bust' ? 'bust' : 'full';
      saveCfg();
      applyPos();
    },
    setLive2DFeel: (fk) => {
      if (!FEEL_PRESETS[fk]) return;
      S.l2dFeel = fk;
      saveCfg();
    },
    playWave: playL2DWave,
    playShowcase: playL2DShowcase,
    reloadLive2D: () => { destroyLive2D(); if (S.skin === 'anko-live2d') ensureLive2DReady(); },
    setMood: (m) => { S.manualMood = m || ''; applyMood(true); },
    setSize: (px) => { S.size = normalizeSize(px); saveCfg(); applyPos(); },
    showBubble, fetchManifest, start, stop,
  };

  EM.register({
    id: PLUGIN_ID,
    name: '桌面小助手',
    desc: '安可Q版 / 安可·Live2D(动态全身+双臂物理) / 安可·立绘 / E宝 / 极简按钮入口切换',
    defaultOn: true,
    actionLabel: '换外观',
    open: openAction,
    start,
    stop,
  });
})();
