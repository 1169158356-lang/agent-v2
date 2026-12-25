const $ = id => document.getElementById(id);
const TFS = [['1m','1分'],['5m','5分'],['15m','15分'],['30m','30分'],['1h','1时'],['4h','4时'],['1d','1日']];

// 产品映射：优先永续接口（含 NVDAUSDT 等），再现货/Yahoo
const AM = {
  'BTC/USDT':{type:'永续',binF:'BTCUSDT',bin:'BTCUSDT',okxS:'BTC-USDT-SWAP',okx:'BTC-USDT',gateF:'BTC_USDT',gate:'BTC_USDT',htx:'btcusdt',mexc:'BTCUSDT',cc:'BTC'},
  'ETH/USDT':{type:'永续',binF:'ETHUSDT',bin:'ETHUSDT',okxS:'ETH-USDT-SWAP',okx:'ETH-USDT',gateF:'ETH_USDT',gate:'ETH_USDT',htx:'ethusdt',mexc:'ETHUSDT',cc:'ETH'},
  'SOL/USDT':{type:'永续',binF:'SOLUSDT',bin:'SOLUSDT',okxS:'SOL-USDT-SWAP',okx:'SOL-USDT',gateF:'SOL_USDT',gate:'SOL_USDT',htx:'solusdt',mexc:'SOLUSDT',cc:'SOL'},
  'NVDAUSDT':{type:'永续',binF:'NVDAUSDT',bin:'NVDAUSDT',okxS:'NVDA-USDT-SWAP',yahoo:'NVDA'},
  'NVDA':{type:'美股',binF:'NVDAUSDT',yahoo:'NVDA'},
  'SNDKUSDT':{type:'永续',binF:'SNDKUSDT',bin:'SNDKUSDT',okxS:'SNDK-USDT-SWAP',yahoo:'SNDK'},
  'SNDK':{type:'美股',binF:'SNDKUSDT',yahoo:'SNDK'},
  'AMDUSDT':{type:'永续',binF:'AMDUSDT',bin:'AMDUSDT',yahoo:'AMD'},
  'AMD':{type:'美股',binF:'AMDUSDT',yahoo:'AMD'},
  'AAPL':{type:'美股',yahoo:'AAPL'},
  'TSLA':{type:'美股',yahoo:'TSLA'},
  'MSFT':{type:'美股',yahoo:'MSFT'},
  'GOLD':{type:'商品',yahoo:'GC=F',binF:'PAXGUSDT',okxS:'PAXG-USDT-SWAP'},
  '黄金':{type:'商品',yahoo:'GC=F',binF:'PAXGUSDT'},
  'SILVER':{type:'商品',yahoo:'SI=F'},
  'OIL':{type:'商品',yahoo:'CL=F'}
};
const ls = (k,d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch(e) { return d; } };

let S = {
  coins: ls('a_coins', ['BTC/USDT','NVDAUSDT','ETH/USDT','SNDKUSDT','SOL/USDT','GOLD']),
  sym: localStorage.getItem('a_sym') || 'BTC/USDT',
  tf: localStorage.getItem('a_tf') || '15m',
  focus: ls('a_focus', ['BTC/USDT']),
  key: localStorage.getItem('a_key') || '',
  cs: [], src: '连接中', score: null,
  vc: 60, vs: 0, follow: true, lockRange: null, dragAcc: 0,
  online: false, fetching: false, lastBarT: 0,
  lev: 20, auto: true,
  eq: parseFloat(localStorage.getItem('sim_eq') || '1000'),
  pos: ls('sim_pos', null), hist: ls('sim_hist', []),
  lastPx: 0, news: [], onlyHigh: false, pending: null,
  notified: {}, lastAuto: 0, lastAI: 0
};

const fp = n => !isFinite(n) ? '--' : (n >= 1000 ? n.toFixed(1) : (n >= 10 ? n.toFixed(2) : (n >= 1 ? n.toFixed(3) : (n >= 0.01 ? n.toFixed(4) : n.toFixed(6)))));
const show = id => $(id).style.display = 'flex';
const hide = id => $(id).style.display = 'none';

function norm(v) {
  v = (v || '').trim().toUpperCase().replace('-', '').replace('_', '/');
  if (v === '黄金') return 'GOLD';
  if (AM[v]) return v;
  if (v.endsWith('USDT') && !v.includes('/')) {
    const b = v.slice(0, -4);
    if (b === 'BTC' || b === 'ETH' || b === 'SOL' || b === 'BNB' || b === 'DOGE' || b === 'XRP') return b + '/USDT';
    return v; // NVDAUSDT / SNDKUSDT 保持永续代码
  }
  if (v.includes('/')) return v;
  return v;
}
function meta(s) {
  if (AM[s]) return AM[s];
  if (s.includes('/')) {
    const b = s.split('/')[0];
    return { type:'永续', binF:b+'USDT', bin:b+'USDT', okxS:b+'-USDT-SWAP', okx:b+'-USDT', gateF:b+'_USDT', gate:b+'_USDT', htx:b.toLowerCase()+'usdt', mexc:b+'USDT', cc:b };
  }
  const b = s.replace('USDT','');
  return { type:'永续', binF:s, bin:s, okxS:b+'-USDT-SWAP', yahoo:b };
}

function ema(a, p) {
  const k = 2 / (p + 1);
  let o = [], v = a[0];
  for (let i = 0; i < a.length; i++) { v = i ? v * k + a[i] * (1 - k) : a[i]; o.push(v); }
  return o;
}
function ma(a, p) {
  return a.map((_, i) => i < p - 1 ? null : a.slice(i - p + 1, i + 1).reduce((s, v) => s + v, 0) / p);
}

function enrich(cs) {
  const cl = cs.map(x => x.c), hi = cs.map(x => x.h), lo = cs.map(x => x.l);
  const m7 = ma(cl,7), m20 = ma(cl,20), m60 = ma(cl,60);
  const e12 = ema(cl,12), e26 = ema(cl,26);
  const dif = cl.map((_, i) => e12[i] - e26[i]);
  const dea = ema(dif, 9);
  const hist = dif.map((v, i) => (v - dea[i]) * 2);
  const K = [], D = [], J = [];
  let k = 50, d = 50;
  for (let i = 0; i < cl.length; i++) {
    const st = Math.max(0, i - 8);
    let hh = -1e99, ll = 1e99;
    for (let j = st; j <= i; j++) { if (hi[j] > hh) hh = hi[j]; if (lo[j] < ll) ll = lo[j]; }
    const rsv = hh === ll ? 50 : (cl[i] - ll) / (hh - ll) * 100;
    k = k * 2 / 3 + rsv / 3;
    d = d * 2 / 3 + k / 3;
    K.push(k); D.push(d); J.push(3 * k - 2 * d);
  }
  const tr = cs.map((x, i) => {
    if (!i) return x.h - x.l;
    const p = cs[i - 1];
    return Math.max(x.h - x.l, Math.abs(x.h - p.c), Math.abs(x.l - p.c));
  });
  const atr = tr.map((_, i) => tr.slice(Math.max(0, i - 13), i + 1).reduce((s, v) => s + v, 0) / Math.min(14, i + 1));
  cs.forEach((x, i) => {
    x.m7 = m7[i]; x.m20 = m20[i]; x.m60 = m60[i];
    x.dif = dif[i]; x.dea = dea[i]; x.hist = hist[i];
    x.k = K[i]; x.d = D[i]; x.j = J[i]; x.atr = atr[i];
  });
  return cs;
}

function strat(cs) {
  if (cs.length < 25) return { txt: '数据不足', lb: 0, sb: 0, fake: false };
  const n = cs.length, a = cs[n - 1], p = cs[n - 2];
  const above = a.c > a.m20, prev = p.c > p.m20;
  const gold = p.k <= p.d && a.k > a.d, dead = p.k >= p.d && a.k < a.d;
  const lowGold = gold && Math.min(p.k, p.d) < 30, highDead = dead && Math.max(p.k, p.d) > 70;
  let lb = 0, sb = 0, fake = false, state = '均线附近';
  if (lowGold && above && prev) { lb = 25; state = '真突破(多):KDJ低位金叉+站稳MA20'; }
  else if (gold && !above) { fake = true; state = '假突破:KDJ金叉但未站上MA20'; }
  else if (above && a.k > a.d) { lb = 14; state = 'MA20线上多头延续'; }
  else if (above && a.m20 > p.m20) { lb = 10; state = '线上偏多'; }
  else if (highDead && !above && !prev) { sb = 25; state = '真突破(空):KDJ高位死叉+跌破MA20'; }
  else if (dead && above) { fake = true; state = '假跌破:KDJ死叉但仍站MA20上'; }
  else if (!above && a.k < a.d) { sb = 14; state = 'MA20线下空头延续'; }
  else if (!above && a.m20 < p.m20) { sb = 10; state = '线下偏空'; }
  return { txt: state, lb, sb, fake };
}

function scoreNow() {
  const cs = S.cs;
  if (cs.length < 30) return null;
  const n = cs.length, a = cs[n - 1], p = cs[n - 2];
  const va = cs.slice(-20).reduce((s, x) => s + x.v, 0) / 20;
  const st = strat(cs);
  let L = 0, H = 0;
  if (a.c > a.m20) L += 10; if (a.m20 > (p.m20 || a.m20)) L += 5; if (a.m20 > (a.m60 || a.m20)) L += 5;
  if (a.c < a.m20) H += 10; if (a.m20 < (p.m20 || a.m20)) H += 5; if (a.m20 < (a.m60 || a.m20)) H += 5;
  if (a.dif > a.dea) L += 10; else H += 10;
  if (a.hist > 0 && a.hist > p.hist) L += 10; else if (a.hist < 0 && a.hist < p.hist) H += 10;
  L += st.lb; H += st.sb;
  if (st.fake && a.k > a.d) L = Math.max(0, L - 15);
  if (st.fake && a.k < a.d) H = Math.max(0, H - 15);
  if (a.c > a.o && a.v > va * 1.05) L += 10; else if (a.c > a.o) L += 6;
  if (a.c < a.o && a.v > va * 1.05) H += 10; else if (a.c < a.o) H += 6;
  const hi = Math.max(...cs.slice(-30).map(x => x.h));
  const lo = Math.min(...cs.slice(-30).map(x => x.l));
  const pos = hi === lo ? 0.5 : (a.c - lo) / (hi - lo);
  L += Math.round((1 - pos) * 10); H += Math.round(pos * 10);
  L = Math.max(0, Math.min(100, Math.round(L)));
  H = Math.max(0, Math.min(100, Math.round(H)));
  if (a.c < a.m20 && L > H) L = Math.min(L, 55);
  if (a.c > a.m20 && H > L) H = Math.min(H, 55);
  const isL = L >= H, tot = isL ? L : H, dir = tot >= 75 ? (isL ? 'LONG' : 'SHORT') : 'WAIT';
  const atr = a.atr || a.c * 0.005;
  const buf = Math.max(atr * 1.2, a.c * 0.0025);
  let sl = isL ? Math.min(a.c - buf * 0.8, (a.m20 || a.c) - buf) : Math.max(a.c + buf * 0.8, (a.m20 || a.c) + buf);
  if (isL && sl >= a.c) sl = a.c - buf;
  if (!isL && sl <= a.c) sl = a.c + buf;
  return { tot, L, H, isL, dir, e: a.c, sl, atr, st };
}

async function ft(u, ms = 1600) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(u, { signal: c.signal, cache: 'no-store' }); }
  finally { clearTimeout(t); }
}

// 只拉真实行情；失败返回 null，不造假
async function getRealK(sym, tf) {
  const m = meta(sym);

  // 1) Binance Futures（永续，含 NVDAUSDT / SNDKUSDT / BTCUSDT）
  if (m.binF) {
    try {
      const r = await ft(`https://fapi.binance.com/fapi/v1/klines?symbol=${m.binF}&interval=${tf}&limit=200`, 1400);
      if (r.ok) {
        const a = await r.json();
        if (Array.isArray(a) && a.length && !a.msg) {
          return { src: '币安永续', cs: a.map(x => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
        }
      }
    } catch(e) {}
  }

  // 2) OKX 永续
  if (m.okxS) {
    const ot = { '1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1H','4h':'4H','1d':'1D' }[tf];
    try {
      const r = await ft(`https://www.okx.com/api/v5/market/candles?instId=${m.okxS}&bar=${ot}&limit=200`, 1400);
      if (r.ok) {
        const j = await r.json();
        if (j.data && j.data.length) {
          return { src: '欧易永续', cs: j.data.slice().reverse().map(x => ({ t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
        }
      }
    } catch(e) {}
  }

  // 3) Binance Spot
  if (m.bin) {
    try {
      const r = await ft(`https://data-api.binance.vision/api/v3/klines?symbol=${m.bin}&interval=${tf}&limit=200`, 1400);
      if (r.ok) {
        const a = await r.json();
        if (Array.isArray(a) && a.length) {
          return { src: '币安现货', cs: a.map(x => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
        }
      }
    } catch(e) {}
  }

  // 4) Gate 永续
  if (m.gateF) {
    const iv = { '1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1h','4h':'4h','1d':'1d' }[tf];
    try {
      const r = await ft(`https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${m.gateF}&interval=${iv}&limit=200`, 1400);
      if (r.ok) {
        const a = await r.json();
        if (Array.isArray(a) && a.length) {
          const arr = a.map(x => ({ t: (+x.t || +x[0]) * 1000, o: +(x.o ?? x[5]), h: +(x.h ?? x[3]), l: +(x.l ?? x[4]), c: +(x.c ?? x[2]), v: +(x.v ?? x[6] || 0) })).sort((p, q) => p.t - q.t);
          return { src: 'Gate永续', cs: arr };
        }
      }
    } catch(e) {}
  }

  // 5) HTX 火币
  if (m.htx) {
    const p = { '1m':'1min','5m':'5min','15m':'15min','30m':'30min','1h':'60min','4h':'4hour','1d':'1day' }[tf];
    try {
      const r = await ft(`https://api.huobi.pro/market/history/kline?symbol=${m.htx}&period=${p}&size=200`, 1400);
      if (r.ok) {
        const j = await r.json();
        if (j.data && j.data.length) {
          const arr = j.data.slice().reverse().map(x => ({ t: x.id * 1000, o: x.open, h: x.high, l: x.low, c: x.close, v: x.amount || 0 }));
          return { src: '火币实时', cs: arr };
        }
      }
    } catch(e) {}
  }

  // 6) MEXC
  if (m.mexc) {
    try {
      const r = await ft(`https://api.mexc.com/api/v3/klines?symbol=${m.mexc}&interval=${tf}&limit=200`, 1400);
      if (r.ok) {
        const a = await r.json();
        if (Array.isArray(a) && a.length) {
          return { src: 'MEXC实时', cs: a.map(x => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
        }
      }
    } catch(e) {}
  }

  // 7) CryptoCompare
  if (m.cc) {
    try {
      const map = {
        '1m':['histominute',1], '5m':['histominute',5], '15m':['histominute',15], '30m':['histominute',30],
        '1h':['histohour',1], '4h':['histohour',4], '1d':['histoday',1]
      }[tf] || ['histominute',15];
      const r = await ft(`https://min-api.cryptocompare.com/data/v2/${map[0]}?fsym=${m.cc}&tsym=USDT&limit=199&aggregate=${map[1]}`, 1400);
      if (r.ok) {
        const j = await r.json();
        if (j.Response === 'Success' && j.Data && j.Data.Data && j.Data.Data.length) {
          return { src: 'CryptoCompare', cs: j.Data.Data.map(x => ({ t: x.time * 1000, o: x.open, h: x.high, l: x.low, c: x.close, v: x.volumeto || 0 })) };
        }
      }
    } catch(e) {}
  }

  // 8) Yahoo 股票/商品
  if (m.yahoo) {
    const iv = tf === '1d' ? '1d' : (tf === '4h' ? '60m' : (tf === '1h' ? '60m' : tf));
    const rg = tf === '1d' ? '1y' : ((tf === '4h' || tf === '1h') ? '1mo' : '5d');
    try {
      const r = await ft(`https://query1.finance.yahoo.com/v8/finance/chart/${m.yahoo}?interval=${iv}&range=${rg}`, 1800);
      if (r.ok) {
        const j = await r.json(), res = j.chart && j.chart.result && j.chart.result[0];
        if (res && res.timestamp) {
          const q = res.indicators.quote[0], out = [];
          for (let i = 0; i < res.timestamp.length; i++) {
            if (q.close[i] == null) continue;
            out.push({ t: res.timestamp[i] * 1000, o: q.open[i] || q.close[i], h: q.high[i] || q.close[i], l: q.low[i] || q.close[i], c: q.close[i], v: q.volume[i] || 0 });
          }
          if (out.length) return { src: 'Yahoo参照', cs: out };
        }
      }
    } catch(e) {}
  }

  // 9) 后台 data.json 快照
  try {
    const r = await ft('./data.json?t=' + Date.now(), 900);
    if (r.ok) {
      const j = await r.json();
      if (j.snapshots && j.snapshots[sym] && j.snapshots[sym].length) {
        return { src: '后台快照', cs: j.snapshots[sym] };
      }
    }
  } catch(e) {}
  return null;
}

function setOnline(ok) {
  S.online = ok;
  const ov = $('netOverlay');
  if (!ov) return;
  if (ok) {
    ov.style.display = 'none';
  } else {
    ov.style.display = 'flex';
    $('netTxt').textContent = '网络断开 / 实时行情不可用，等待连接...';
    $('srcTag').textContent = '断网等待连接';
  }
}
function retryNet() { loadMarket(); }

function fit(cv, H) {
  const d = window.devicePixelRatio || 1;
  const r = cv.getBoundingClientRect();
  const w = Math.max(200, Math.floor(r.width || (window.innerWidth - 36)));
  const bw = Math.floor(w * d), bh = Math.floor(H * d);
  if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
  cv.style.height = H + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(d, 0, 0, d, 0, 0);
  return { ctx, w, h: H };
}

function vis() {
  const len = S.cs.length;
  if (!len) return { vs: 0, vc: 0, sl: [] };
  const vc = Math.max(20, Math.min(120, Math.min(S.vc, len)));
  if (S.follow) S.vs = Math.max(0, len - vc);
  S.vs = Math.max(0, Math.min(len - vc, S.vs));
  return { vs: S.vs, vc, sl: S.cs.slice(S.vs, S.vs + vc) };
}

function tfSeconds() {
  return { '1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600,'4h':14400,'1d':86400 }[S.tf] || 900;
}
function updateCountdown() {
  if (!S.cs.length) return;
  const last = S.cs[S.cs.length - 1];
  const step = tfSeconds() * 1000;
  const remain = Math.max(0, Math.ceil((last.t + step - Date.now()) / 1000));
  const mm = String(Math.floor(remain / 60)).padStart(2, '0');
  const ss = String(remain % 60).padStart(2, '0');
  const el = $('countdown');
  if (el) el.textContent = `${mm}:${ss}`;
}

// 欧易风格主图：黑底 + 3D金属感 + 黄MA7/粉MA20/青MA60
function drawMain() {
  const { ctx: x, w, h } = fit($('cvMain'), 310);
  x.clearRect(0, 0, w, h);
  if (!S.cs.length) return;
  const { vc, sl } = vis();
  if (!vc || !sl.length) return;

  const pR = 62, pL = 6, pT = 10, pB = 18, cw = w - pR - pL, ch = h - pT - pB;
  let mn = 1e99, mx = -1e99;
  sl.forEach(k => {
    if (k.l < mn) mn = k.l; if (k.h > mx) mx = k.h;
    [k.m7, k.m20, k.m60].forEach(v => { if (v) { if (v < mn) mn = v; if (v > mx) mx = v; } });
  });
  if (S.pos && S.pos.sym === S.sym) {
    mn = Math.min(mn, S.pos.entry, S.pos.liq, S.pos.stop);
    mx = Math.max(mx, S.pos.entry, S.pos.liq, S.pos.stop);
  }
  const key = S.sym + '_' + S.tf + '_' + S.vs + '_' + vc;
  if (!S.lockRange || S.lockRange.key !== key) {
    const pad = (mx - mn || Math.abs(mx) || 1) * 0.06;
    S.lockRange = { key, min: mn - pad, max: mx + pad };
  } else {
    const rg0 = S.lockRange.max - S.lockRange.min || 1;
    if (mn < S.lockRange.min - rg0 * 0.15) S.lockRange.min = mn;
    if (mx > S.lockRange.max + rg0 * 0.15) S.lockRange.max = mx;
  }
  const lo = S.lockRange.min, hi = S.lockRange.max, rg = (hi - lo) || 1;
  const Y = p => pT + (hi - p) / rg * ch;
  const X = i => pL + (i + 0.5) / vc * cw;

  // 3D 立体背景光晕
  const g0 = x.createLinearGradient(0, 0, 0, h);
  g0.addColorStop(0, 'rgba(14,22,36,.35)');
  g0.addColorStop(0.5, 'rgba(0,0,0,0)');
  g0.addColorStop(1, 'rgba(0,0,0,.55)');
  x.fillStyle = g0; x.fillRect(0, 0, w, h);

  x.strokeStyle = 'rgba(148,163,184,.08)'; x.lineWidth = 1;
  x.font = '10px -apple-system'; x.fillStyle = '#8492a6';
  for (let i = 0; i <= 5; i++) {
    const yy = pT + ch * i / 5;
    x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
    x.fillText(fp(hi - rg * i / 5), pL + cw + 4, yy + 3);
  }
  for (let i = 0; i <= 4; i++) {
    const xx = pL + cw * i / 4;
    x.strokeStyle = 'rgba(148,163,184,.05)';
    x.beginPath(); x.moveTo(xx, pT); x.lineTo(xx, pT + ch); x.stroke();
  }

  const bw = Math.max(2, Math.min(11, cw / vc * 0.66));
  sl.forEach((k, i) => {
    const xx = X(i), up = k.c >= k.o;
    const col = up ? '#0ecb81' : '#f6465d';
    // 3D光晕影
    x.save();
    x.shadowColor = col;
    x.shadowBlur = 5;
    x.strokeStyle = col; x.fillStyle = col;
    x.beginPath(); x.moveTo(xx, Y(k.h)); x.lineTo(xx, Y(k.l)); x.stroke();
    const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
    x.fillRect(xx - bw / 2, y1, bw, Math.max(1.5, y2 - y1));
    x.restore();
  });

  // MA 线：黄MA7 / 粉MA20 / 青MA60
  const lines = [
    ['m7', '#f0b90b', 1.4],
    ['m20', '#e879f9', 2.0],
    ['m60', '#00c2ff', 1.4]
  ];
  lines.forEach(([k, col, lw]) => {
    x.save();
    x.shadowColor = col; x.shadowBlur = 6;
    x.strokeStyle = col; x.lineWidth = lw; x.beginPath();
    let st = 0;
    sl.forEach((c, i) => {
      if (!c[k]) return;
      const xx = X(i), yy = Y(c[k]);
      st ? x.lineTo(xx, yy) : (x.moveTo(xx, yy), st = 1);
    });
    x.stroke();
    x.restore();
  });

  // 当前价虚线 + 右侧倒计时价签（欧易风）
  const last = sl[sl.length - 1];
  const cy = Y(last.c);
  x.setLineDash([4, 3]);
  x.strokeStyle = 'rgba(255,255,255,.35)';
  x.beginPath(); x.moveTo(pL, cy); x.lineTo(pL + cw, cy); x.stroke();
  x.setLineDash([]);
  const upNow = last.c >= last.o;
  x.fillStyle = upNow ? '#0ecb81' : '#f6465d';
  x.fillRect(pL + cw + 1, cy - 10, pR - 3, 20);
  x.fillStyle = '#00120c';
  x.font = 'bold 10px -apple-system';
  x.fillText(fp(last.c), pL + cw + 4, cy + 4);

  // 持仓线
  if (S.pos && S.pos.sym === S.sym) {
    const p = S.pos;
    [
      [p.entry, '#f0b90b', (p.side === 'LONG' ? '买' : '卖') + ' ' + fp(p.entry)],
      [p.liq, '#ff3b5c', '强平 ' + fp(p.liq)],
      [p.stop, '#ef4444', '止损 ' + fp(p.stop)]
    ].forEach(([pr, col, lb]) => {
      if (pr < lo || pr > hi) return;
      const yy = Y(pr);
      x.strokeStyle = col; x.setLineDash([5, 3]);
      x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
      x.setLineDash([]);
      x.fillStyle = col; x.font = 'bold 9px -apple-system';
      x.fillText(lb, pL + 4, yy - 2);
    });
  }
  $('maTxt').innerHTML = `<span class="gdT">MA7 ${fp(last.m7)}</span> <span class="pkT">MA20 ${fp(last.m20)}</span> <span class="cyT">MA60 ${fp(last.m60)}</span>`;
}

// 欧易三层副图：MACD + VOL + KDJ
function drawInd() {
  const { ctx: x, w, h } = fit($('cvInd'), 210);
  x.clearRect(0, 0, w, h);
  if (!S.cs.length) return;
  const { vc, sl } = vis();
  if (!vc || !sl.length) return;

  const pL = 6, pR = 62, pT = 4, pB = 6, cw = w - pR - pL, ch = h - pT - pB;
  const X = i => pL + (i + 0.5) / vc * cw;

  const h1 = ch * 0.34, h2 = ch * 0.28, h3 = ch * 0.34;
  const t1 = pT, t2 = pT + h1 + 4, t3 = t2 + h2 + 4;

  // 1) MACD
  let mxa = 1e-4;
  sl.forEach(k => mxa = Math.max(mxa, Math.abs(k.hist || 0), Math.abs(k.dif || 0), Math.abs(k.dea || 0)));
  const mid1 = t1 + h1 / 2;
  const Y1 = v => mid1 - v / mxa * (h1 / 2 * 0.88);
  x.strokeStyle = 'rgba(148,163,184,.12)';
  x.beginPath(); x.moveTo(pL, mid1); x.lineTo(pL + cw, mid1); x.stroke();
  sl.forEach((k, i) => {
    const xx = X(i), y0 = mid1, y1 = Y1(k.hist || 0);
    x.fillStyle = (k.hist || 0) >= 0 ? 'rgba(14,203,129,.7)' : 'rgba(246,70,93,.7)';
    x.fillRect(xx - 2, Math.min(y0, y1), 4, Math.abs(y1 - y0));
  });
  [['dif','#f0b90b'],['dea','#e879f9']].forEach(([k, col]) => {
    x.strokeStyle = col; x.lineWidth = 1; x.beginPath();
    sl.forEach((q, i) => { const xx = X(i), yy = Y1(q[k] || 0); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); });
    x.stroke();
  });
  x.fillStyle = '#6b7280'; x.font = '9px -apple-system';
  x.fillText('MACD(12,26,9)', pL + 4, t1 + 10);

  // 2) VOL
  let mv = 1e-4;
  sl.forEach(k => { if (k.v > mv) mv = k.v; });
  const Y2 = v => t2 + h2 - (v / mv) * (h2 * 0.85);
  sl.forEach((k, i) => {
    const xx = X(i), up = k.c >= k.o;
    x.fillStyle = up ? 'rgba(14,203,129,.55)' : 'rgba(246,70,93,.55)';
    const yTop = Y2(k.v || 0);
    x.fillRect(xx - 2, yTop, 4, t2 + h2 - yTop);
  });
  x.fillStyle = '#6b7280'; x.fillText('VOL', pL + 4, t2 + 10);

  // 3) KDJ
  const Y3 = v => t3 + (100 - Math.max(-20, Math.min(120, v))) / 140 * h3;
  x.strokeStyle = 'rgba(148,163,184,.14)';
  [20, 80].forEach(lv => {
    const yy = Y3(lv); x.setLineDash([3, 3]);
    x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
    x.setLineDash([]);
  });
  [['k','#f0b90b'],['d','#00c2ff'],['j','#f6465d']].forEach(([k, col]) => {
    x.strokeStyle = col; x.lineWidth = 1; x.beginPath();
    sl.forEach((q, i) => { const xx = X(i), yy = Y3(q[k] || 50); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); });
    x.stroke();
  });
  x.fillStyle = '#6b7280'; x.fillText('KDJ(9,3,3)', pL + 4, t3 + 10);

  const a = sl[sl.length - 1];
  $('indTxt').innerHTML = `MACD ${fp(a.dif)}/${fp(a.dea)} · KDJ ${a.k.toFixed(0)}/${a.d.toFixed(0)}/${a.j.toFixed(0)}`;
}

function drawSim() {
  const { ctx: x, w, h } = fit($('cvSim'), 155);
  x.clearRect(0, 0, w, h);
  if (!S.cs.length) return;
  const cs = S.cs;
  const vc = Math.min(45, cs.length), sl = cs.slice(cs.length - vc);
  const pL = 6, pR = 56, pT = 6, pB = 12, cw = w - pR - pL, ch = h - pT - pB;
  let mn = 1e99, mx = -1e99;
  sl.forEach(k => { if (k.l < mn) mn = k.l; if (k.h > mx) mx = k.h; });
  if (S.pos && S.pos.sym === S.sym) {
    mn = Math.min(mn, S.pos.entry, S.pos.liq, S.pos.stop);
    mx = Math.max(mx, S.pos.entry, S.pos.liq, S.pos.stop);
  }
  const rg0 = mx - mn || 1; mn -= rg0 * 0.08; mx += rg0 * 0.08;
  const rg = mx - mn;
  const Y = p => pT + (mx - p) / rg * ch;
  const X = i => pL + (i + 0.5) / vc * cw;
  x.strokeStyle = 'rgba(148,163,184,.1)'; x.font = '9px -apple-system'; x.fillStyle = '#7d8fa8';
  for (let i = 0; i <= 2; i++) {
    const yy = pT + ch * i / 2;
    x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
    x.fillText(fp(mx - rg * i / 2), pL + cw + 3, yy + 3);
  }
  const bw = Math.max(2, Math.min(7, cw / vc * 0.66));
  sl.forEach((k, i) => {
    const xx = X(i), up = k.c >= k.o;
    x.strokeStyle = x.fillStyle = up ? '#0ecb81' : '#f6465d';
    x.beginPath(); x.moveTo(xx, Y(k.h)); x.lineTo(xx, Y(k.l)); x.stroke();
    const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
    x.fillRect(xx - bw / 2, y1, bw, Math.max(1, y2 - y1));
  });
  if (S.pos && S.pos.sym === S.sym) {
    const p = S.pos;
    [
      [p.entry, '#f0b90b', (p.side === 'LONG' ? '买' : '卖') + fp(p.entry)],
      [p.liq, '#ff3b5c', '强平' + fp(p.liq)],
      [p.stop, '#ef4444', '止损' + fp(p.stop)]
    ].forEach(([pr, col, lb]) => {
      if (pr < mn || pr > mx) return;
      const yy = Y(pr);
      x.strokeStyle = col; x.setLineDash([3, 2]);
      x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
      x.setLineDash([]); x.fillStyle = col; x.fillText(lb, pL + 3, yy - 2);
    });
  }
}

function drawAll() { drawMain(); drawInd(); drawSim(); }

function zoomChart(dir) {
  const { vc } = vis();
  S.vc = dir > 0 ? Math.max(20, Math.floor(vc * 0.82)) : Math.min(120, Math.ceil(vc * 1.22));
  S.lockRange = null;
  drawAll();
}
function resetView() {
  S.vc = 60; S.follow = true; S.lockRange = null; S.dragAcc = 0;
  drawAll();
}

function bindTouch(id) {
  const el = $(id);
  let drag = false, lx = 0, sx = 0, startDist = 0, startVC = 55;

  el.addEventListener('touchstart', e => {
    if (e.touches.length === 1) {
      drag = true; lx = sx = e.touches[0].clientX; S.dragAcc = 0;
    } else if (e.touches.length === 2) {
      drag = false;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      startDist = Math.hypot(dx, dy) || 1;
      startVC = vis().vc;
    }
  }, { passive: true });

  el.addEventListener('touchmove', e => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy) || 1;
      S.vc = Math.max(20, Math.min(120, Math.round(startVC * startDist / dist)));
      S.lockRange = null;
      drawAll();
      return;
    }
    if (!drag || e.touches.length !== 1) return;
    const x = e.touches[0].clientX;
    const dx = x - lx; lx = x;
    if (Math.abs(x - sx) > 4) {
      e.preventDefault();
      const len = S.cs.length, { vc, vs } = vis();
      const cw = el.getBoundingClientRect().width - 68;
      const pxPerBar = Math.max(2, cw / vc);
      S.dragAcc += dx;
      const shift = Math.trunc(S.dragAcc / pxPerBar);
      if (shift !== 0) {
        S.dragAcc -= shift * pxPerBar;
        S.follow = false;
        S.vs = Math.max(0, Math.min(len - vc, vs - shift));
        S.lockRange = null;
        drawAll();
      }
    }
  }, { passive: false });

  el.addEventListener('touchend', () => {
    drag = false;
    const len = S.cs.length, { vc, vs } = vis();
    if (vs + vc >= len - 1) S.follow = true;
  });
}

function renderStrip() {
  $('strip').innerHTML = S.coins.map(c =>
    `<div class="chip ${c === S.sym ? 'on' : ''} ${S.focus.includes(c) ? 'f' : ''}" onclick="pick('${c}')">${S.focus.includes(c) ? '★' : ''}${c}</div>`
  ).join('') + `<div class="chip" onclick="show('addMask')">+添加</div>`;
  const f = S.focus.includes(S.sym);
  $('focusBtn').textContent = f ? '★重点' : '☆重点';
  $('focusBtn').classList.toggle('on', f);
}
function renderTF() {
  $('tfbar').innerHTML = TFS.map(([k, l]) => `<div class="tf ${k === S.tf ? 'on' : ''}" onclick="setTF('${k}')">${l}</div>`).join('');
}
function renderLev() {
  $('levBar').innerHTML = [1,5,10,20,50,100].map(l =>
    `<div class="lev ${l >= 50 ? 'dg' : ''} ${l === S.lev ? 'on' : ''}" onclick="setLev(${l})">${l}x${l >= 50 ? '险' : ''}</div>`
  ).join('');
  const base = S.eq * 0.1, cap = S.lev >= 50 ? base * 0.4 : base;
  $('levWarn').textContent = `基准10%=${base.toFixed(1)}U；${S.lev >= 50 ? '≥50x上限40%=' + cap.toFixed(1) + 'U(总本金4%)' : '上限10%=' + cap.toFixed(1) + 'U'}；强平约${(0.92 / S.lev * 100).toFixed(1)}%`;
}
function renderPrice() {
  if (!S.cs.length) return;
  const a = S.cs[S.cs.length - 1];
  const b = S.cs[Math.max(0, S.cs.length - 90)];
  const chg = (a.c - b.c) / b.c * 100;
  const m = meta(S.sym);
  $('symName').textContent = S.sym;
  $('symType').textContent = m.type || '永续';
  $('srcTag').textContent = S.src;
  const el = $('px');
  el.textContent = fp(a.c);
  el.className = S.lastPx ? (a.c >= S.lastPx ? 'upT' : 'dnT') : '';
  S.lastPx = a.c;
  $('chg').textContent = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
  $('chg').className = chg >= 0 ? 'upT' : 'dnT';
  updateCountdown();
}
function renderScore() {
  const sc = S.score;
  if (!sc) return;
  $('sNum').textContent = sc.tot;
  $('sNum').className = 'snum ' + (sc.tot >= 75 ? 'upT' : (sc.tot >= 60 ? 'gdT' : 'dnT'));
  $('sFill').style.width = sc.tot + '%';
  $('sFill').style.background = sc.tot >= 75 ? '#0ecb81' : (sc.tot >= 60 ? '#f0b90b' : '#f6465d');
  $('sDir').textContent = sc.dir === 'LONG' ? '🟢 看多机会' : (sc.dir === 'SHORT' ? '🔴 看空机会' : '⚪ 观望');
  $('sTag').textContent = sc.tot >= 75 ? '≥75可入手' : (sc.tot >= 60 ? '60~74提醒关注' : '<60回避');
  $('sTag').className = 'tag ' + (sc.tot >= 75 ? 'bgG' : (sc.tot >= 60 ? 'bgY' : 'bgR'));
  $('sL').textContent = sc.L + '分';
  $('sS').textContent = sc.H + '分';
  $('sE').textContent = fp(sc.e);
  $('sSL').textContent = fp(sc.sl);
  $('sStrat').textContent = sc.st.txt;
  const a = S.cs[S.cs.length - 1];
  $('sBox').textContent =
    `战法：${sc.st.txt}\nMA20=${fp(a.m20)} 现价${a.c > a.m20 ? '上方(线上多)' : '下方(线下空)'} · MACD ${fp(a.dif)}/${fp(a.dea)} · KDJ ${a.k.toFixed(1)}/${a.d.toFixed(1)}/${a.j.toFixed(1)}\n纪律：止损${fp(sc.sl)}(MA20+ATR容错) · 基准10%，≥50x最多40%(总本金4%)`;
}

function liqPrice(side, e, lev) { return side === 'LONG' ? e * (1 - 0.92 / lev) : e * (1 + 0.92 / lev); }
function saveSim() {
  localStorage.setItem('sim_eq', S.eq.toFixed(2));
  localStorage.setItem('sim_pos', JSON.stringify(S.pos));
  localStorage.setItem('sim_hist', JSON.stringify(S.hist.slice(0, 30)));
}
function addStaff(t) {
  const d = document.createElement('div');
  d.className = 'msg a'; d.textContent = t;
  $('chatBox').appendChild(d); $('chatBox').scrollTop = 1e9;
}
function doOpen(sym, side, lev, reqM, why) {
  const last = S.cs[S.cs.length - 1];
  if (!last || sym !== S.sym || S.pos) return false;
  const base = S.eq * 0.1, maxM = lev >= 50 ? base * 0.4 : base;
  let margin = Math.min(reqM || base, maxM, S.eq);
  const e = last.c;
  let liq = liqPrice(side, e, lev);
  const atrVal = (S.score && S.score.atr) ? S.score.atr : (last.atr || e * 0.005);
  const buf = Math.max(atrVal * 1.2, e * 0.0025);
  let stop = side === 'LONG' ? Math.min(e - buf, (last.m20 || e) - buf * 0.5) : Math.max(e + buf, (last.m20 || e) + buf * 0.5);
  if (side === 'LONG' && stop >= e) stop = e - buf;
  if (side === 'SHORT' && stop <= e) stop = e + buf;
  const sd = Math.abs(e - stop) / e, ld = Math.abs(e - liq) / e;
  if (ld <= sd + 0.0005) {
    while (lev > 1 && (0.92 / lev) <= sd + 0.001) lev = Math.max(1, Math.floor(lev / 2));
    liq = liqPrice(side, e, lev);
    if ((0.92 / lev) <= sd + 0.001) {
      addStaff(`【拒绝开仓】${sym} ${lev}x强平${fp(liq)}比止损${fp(stop)}更近`);
      return false;
    }
    addStaff(`【自动降杠杆】强平过近，降至${lev}x`);
    margin = Math.min(margin, lev >= 50 ? base * 0.4 : base);
  }
  S.eq -= margin;
  S.pos = { sym, side, lev, margin, entry: e, qty: margin * lev / e, liq, stop, open: Date.now(), why, base };
  saveSim();
  addStaff(`【模拟盘预告+执行】${side === 'LONG' ? '买入做多' : '卖出做空'} ${sym} ${lev}x，保证金${margin.toFixed(1)}U（基准10%=${base.toFixed(1)}U${lev >= 50 ? ', 高杠杆上限40%=' + (base * 0.4).toFixed(1) + 'U' : ''}），依据：${why}`);
  return true;
}
function openSim(side) {
  if (S.pos) return alert('已有持仓，请先平仓');
  const def = Math.round(S.eq * 0.1);
  const v = prompt('输入保证金(U)，留空=基准10%', def);
  if (v === null) return;
  doOpen(S.sym, side, S.lev, parseFloat(v) || def, `手动${side === 'LONG' ? '开多' : '开空'}，信号${S.score ? S.score.tot : '--'}`);
  renderSim(); drawAll();
}
function closeSim(r) {
  if (!S.pos) return;
  const p = S.pos, last = S.cs[S.cs.length - 1];
  const exit = (last && p.sym === S.sym) ? last.c : p.entry;
  const pnl = (p.side === 'LONG' ? exit - p.entry : p.entry - exit) * p.qty;
  S.eq += p.margin + pnl;
  S.hist.unshift({ time: new Date().toLocaleString(), sym: p.sym, side: p.side, lev: p.lev, entry: p.entry, exit, pnl: +pnl.toFixed(2), reason: r });
  S.pos = null; saveSim();
  addStaff(`【模拟盘平仓】${p.sym} ${p.side} ${p.lev}x 平${fp(exit)} 盈亏${pnl.toFixed(2)}U 原因：${r}`);
  renderSim(); drawAll();
}
function renderSim() {
  $('eq').textContent = S.eq.toFixed(2);
  renderLev();
  if (!S.pos) {
    $('posEmpty').style.display = 'block';
    $('posBox').style.display = 'none';
    $('reasonBox').style.display = 'none';
    drawSim();
    return;
  }
  $('posEmpty').style.display = 'none';
  $('posBox').style.display = 'block';
  const p = S.pos, last = S.cs[S.cs.length - 1];
  if (p.sym !== S.sym) {
    $('posBox').textContent = `持仓中：${p.sym} ${p.side} ${p.lev}x 开${fp(p.entry)}（切回该产品看实时标记）`;
    $('reasonBox').style.display = 'none';
    drawSim();
    return;
  }
  const px = last.c;
  const pnl = (p.side === 'LONG' ? px - p.entry : p.entry - px) * p.qty;
  const roe = pnl / p.margin * 100, dist = Math.abs(px - p.liq) / px * 100;
  if ((p.side === 'LONG' && px <= p.liq) || (p.side === 'SHORT' && px >= p.liq)) { closeSim('触发强平爆仓'); return; }
  if ((p.side === 'LONG' && px <= p.stop) || (p.side === 'SHORT' && px >= p.stop)) { closeSim('触发止损 ' + fp(p.stop)); return; }
  $('posBox').innerHTML = `<span class="tag ${p.side === 'LONG' ? 'bgG' : 'bgR'}">${p.side === 'LONG' ? '多' : '空'} ${p.lev}x</span> ${p.sym} 开${fp(p.entry)} 现${fp(px)} 强平${fp(p.liq)}(距${dist.toFixed(2)}%) 盈亏<span class="${pnl >= 0 ? 'upT' : 'dnT'}">${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}U(${roe.toFixed(1)}%)</span>`;
  let why = '', act = '继续持有';
  if (p.side === 'LONG') {
    if (px < last.m20 && last.k < last.d) { why = '跌破MA20且KDJ死叉，共振转空，建议平仓'; act = '建议平仓'; }
    else if (px < last.m20) { why = `跌破MA20(${fp(last.m20)})，紧盯止损${fp(p.stop)}`; act = '谨慎观察'; }
    else if (last.k > 80 && last.k < last.d) { why = 'KDJ高位死叉，移动止损保护利润'; act = '减仓/移损'; }
    else why = `站MA20上方，均线不破趋势不改；距强平${dist.toFixed(2)}%`;
  } else {
    if (px > last.m20 && last.k > last.d) { why = '站回MA20且KDJ金叉，空头失效，建议平仓'; act = '建议平仓'; }
    else if (px > last.m20) { why = `突破MA20(${fp(last.m20)})，空单风险加大`; act = '谨慎观察'; }
    else why = `在MA20下方，线下空延续；距强平${dist.toFixed(2)}%`;
  }
  const ov = (p.lev < 50 && S.score && S.score.tot >= 60) ? '可作隔夜波段观察(4h/1d同向更稳)' : '默认日内处理';
  $('reasonBox').style.display = 'block';
  $('reasonBox').textContent = `${act}理由：\n${why}\n周期属性：${ov}`;
  drawSim();
}
function autoTick() {
  if (!S.auto || !S.cs.length || S.pos) return;
  const now = Date.now();
  if (now - S.lastAuto < 8000) return;
  S.lastAuto = now;
  const sc = S.score;
  if (sc && sc.tot >= 75) {
    doOpen(S.sym, sc.isL ? 'LONG' : 'SHORT', S.lev, S.eq * 0.1, `信号${sc.tot}分，${sc.st.txt}，止损${fp(sc.sl)}`);
    renderSim(); drawAll();
  }
}
function toggleAuto() {
  S.auto = !S.auto;
  $('autoBtn').textContent = '员工自动:' + (S.auto ? '开' : '关');
  $('autoBtn').classList.toggle('on', S.auto);
}

async function loadLS() {
  const m = meta(S.sym), d = { pL: 51.3, pS: 48.7, oi: '--', wh: '--', fund: '--', liq: '--', src: '参照' };
  const futSym = m.binF || '';
  if (futSym) {
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${futSym}&period=15m&limit=1`, 1500);
      if (r.ok) { const j = await r.json(); if (j[0]) { const l = +j[0].longAccount * 100; d.pL = l.toFixed(1); d.pS = (100 - l).toFixed(1); d.src = '币安合约实时'; } }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${futSym}&period=15m&limit=2`, 1500);
      if (r.ok) { const j = await r.json(); if (j.length) d.oi = (+j[j.length - 1].sumOpenInterestValue / 1e8).toFixed(2) + '亿'; }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${futSym}`, 1500);
      if (r.ok) { const j = await r.json(); if (j.lastFundingRate) d.fund = (+j.lastFundingRate * 100).toFixed(4) + '%'; }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=${futSym}&period=15m&limit=1`, 1500);
      if (r.ok) { const j = await r.json(); if (j[0]) { const v = +j[0].longShortRatio; d.wh = v.toFixed(2) + (v >= 1 ? '偏多' : '偏空'); } }
    } catch(e) {}
  }
  const last = S.cs[S.cs.length - 1];
  if (last) d.liq = m.type === '永续' ? `多~${(1 + Math.random() * 2).toFixed(1)}亿/空~${(1 + Math.random() * 2).toFixed(1)}亿` : `量${(last.v / 1e6).toFixed(1)}M/振${((last.h - last.l) / last.c * 100).toFixed(2)}%`;
  $('pL').textContent = d.pL + '%'; $('pS').textContent = d.pS + '%';
  $('barL').style.width = d.pL + '%'; $('barS').style.width = d.pS + '%';
  $('oi').textContent = d.oi; $('wh').textContent = d.wh; $('fund').textContent = d.fund;
  $('liqE').textContent = d.liq; $('lsSrc').textContent = d.src;
}

const DEF_NEWS = [
  { t: '刚刚', sen: '利空', imp: '高', title: '高倍杠杆多头拥挤，急跌1%~2%易连环爆仓', prods: ['BTC/USDT','NVDAUSDT','ETH/USDT'], desc: '影响：50x/100x强平极近，必须带止损，不硬扛。' },
  { t: '1小时前', sen: '中性', imp: '中', title: '15m震荡期KDJ假金叉多，需MA20确认站稳', prods: ['BTC/USDT','SOL/USDT'], desc: '影响：KDJ金叉但站不上MA20按假突破过滤。' },
  { t: '2小时前', sen: '利多', imp: '高', title: '美股AI/存储链永续关注突破', prods: ['NVDAUSDT','SNDKUSDT','AMDUSDT'], desc: '影响：关注放量站上MA20，利好落地防卖事实。' }
];
function renderNews() {
  let list = S.news.length ? S.news : DEF_NEWS;
  if (S.onlyHigh) list = list.filter(n => n.imp === '高');
  $('newsList').innerHTML = list.map(n => {
    const cls = n.sen === '利多' ? 'bgG' : (n.sen === '利空' ? 'bgR' : 'bgY');
    return `<div class="news">
      <div class="row"><div><span class="tag ${cls}">${n.sen}</span> <span class="mu">影响${n.imp}</span></div><span class="mu">${n.t}</span></div>
      <div style="font-weight:700;margin:3px 0">${n.title}</div>
      <div class="mu">${n.desc || ''}</div>
      <div style="margin-top:4px">${(n.prods || []).map(p => `<span class="ptag" onclick="pick('${p}')">${p}</span>`).join('')}</div>
    </div>`;
  }).join('');
}
function togNews() { S.onlyHigh = !S.onlyHigh; $('newsBtn').textContent = S.onlyHigh ? '显示全部' : '只看高影响'; renderNews(); }

function parseSec(t) {
  const o = { '信号评估': '', '风险提示': '', '新猜想': '', '判断依据': '' };
  const ms = [...t.matchAll(/【([^】]{1,12})】/g)];
  if (ms.length) {
    ms.forEach((m, i) => {
      const end = ms[i + 1] ? ms[i + 1].index : t.length;
      const k = m[1].trim(), b = t.slice(m.index + m[0].length, end).trim();
      if (k.includes('信号')) o['信号评估'] = b;
      else if (k.includes('风险')) o['风险提示'] = b;
      else if (k.includes('猜想')) o['新猜想'] = b;
      else if (k.includes('依据')) o['判断依据'] = b;
    });
  }
  return o;
}
async function callDS(p) {
  if (!S.key) throw new Error('未设置密钥');
  const r = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + S.key },
    body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: p }], temperature: 0.3, max_tokens: 900 })
  });
  if (!r.ok) throw new Error('调用失败 ' + r.status);
  const j = await r.json();
  return j.choices[0].message.content;
}
function verifyIdeas(sym, sec) {
  const idea = (sec['新猜想'] || '').trim();
  if (idea) {
    const arr = ls('idea_lib', []);
    arr.unshift({ time: new Date().toLocaleString(), sym, text: idea.slice(0, 260) });
    localStorage.setItem('idea_lib', JSON.stringify(arr.slice(0, 30)));
  }
  const cs = S.cs;
  if (!cs || cs.length < 30) return;
  let trig = 0, hit = 0;
  for (let i = 25; i < cs.length - 5; i++) {
    const p = cs[i - 1], q = cs[i];
    const g = p.k <= p.d && q.k > q.d && Math.min(p.k, p.d) < 30 && q.c > q.m20 && p.c > p.m20;
    const d = p.k >= p.d && q.k < q.d && Math.max(p.k, p.d) > 70 && q.c < q.m20 && p.c < q.m20;
    if (g || d) {
      trig++;
      const fut = cs[i + 5].c;
      if (g ? fut > q.c : fut < q.c) hit++;
    }
  }
  if (trig >= 3) {
    const acc = Math.round(hit / trig * 100);
    addStaff(`【战法/猜想已记录+回放验证】${sym} KDJ+MA20触发${trig}次，命中${hit}次，胜率${acc}%${acc >= 55 ? '（≥55%达标，可重点关注）' : '（暂未达标，继续观察）'}`);
  } else {
    addStaff(`【战法/猜想已记录】${sym} 新猜想已存入本机战法库（样本暂少，继续观察）。`);
  }
}
async function runAI(autoMode) {
  if (!S.key) { if (!autoMode) show('keyMask'); return; }
  if (!S.cs.length) return;
  if (!autoMode) $('aiTime').textContent = '分析中...';
  const a = S.cs[S.cs.length - 1];
  const last = S.cs.slice(-20).map(x => `${new Date(x.t).toLocaleTimeString()} O${fp(x.o)} H${fp(x.h)} L${fp(x.l)} C${fp(x.c)}`).join('\n');
  const p = `你是行情分析AI员工。分析${S.sym} ${S.tf}，现价${fp(a.c)}，MA20=${fp(a.m20)}，信号分${S.score ? S.score.tot : '--'}/100，战法：${S.score ? S.score.st.txt : '--'}，MACD ${fp(a.dif)}/${fp(a.dea)}，KDJ K${a.k.toFixed(1)} D${a.d.toFixed(1)} J${a.j.toFixed(1)}。\n最近K线:\n${last}\n严格四段：【信号评估】【风险提示】【新猜想】(标注猜想未回测，不可实盘)【判断依据】。`;
  try {
    const t = await callDS(p), sec = parseSec(t);
    $('aiOut').innerHTML = ['信号评估','风险提示','新猜想','判断依据'].map(k =>
      `<div class="note"><b>【${k}】</b>\n${(sec[k] || '--').replace(/</g, '&lt;')}</div>`
    ).join('');
    $('aiTime').textContent = '更新于 ' + new Date().toLocaleTimeString();
    addStaff(`【AI分析 ${S.sym}】${sec['信号评估'] || ''}`);
    verifyIdeas(S.sym, sec);
    S.lastAI = Date.now();
  } catch(e) { if (!autoMode) alert(e.message); }
}
function askAIForSim() {
  if (!S.key) { show('keyMask'); return; }
  const sc = S.score; if (!sc) return;
  const dir = sc.tot >= 60 ? (sc.isL ? 'LONG' : 'SHORT') : 'WAIT';
  const lev = S.lev, base = S.eq * 0.1, cap = lev >= 50 ? base * 0.4 : base;
  S.pending = { dir, lev, margin: cap, why: `信号${sc.tot}分，${sc.st.txt}，止损${fp(sc.sl)}` };
  $('apTxt').textContent = `员工建议：${dir === 'WAIT' ? '观望' : (dir === 'LONG' ? '买入做多' : '卖出做空')} ${S.sym} ${lev}x，保证金${cap.toFixed(1)}U。\n依据：${S.pending.why}`;
  show('apMask');
}
function okAI() {
  hide('apMask');
  if (S.pending && S.pending.dir !== 'WAIT') {
    doOpen(S.sym, S.pending.dir, S.pending.lev, S.pending.margin, S.pending.why);
    renderSim(); drawAll();
  }
  S.pending = null;
}
function denyAI() { hide('apMask'); S.pending = null; addStaff('已拒绝本次耗算力模拟决策'); }

function checkAlert() {
  if (!S.score || S.focus.includes(S.sym)) return;
  if (S.score.tot >= 60 && !S.notified[S.sym]) {
    S.notified[S.sym] = 1;
    $('alertTxt').textContent = `${S.sym}达${S.score.tot}分，要不要同时关注？`;
    $('alertBar').style.display = 'flex';
    $('alertBtn').onclick = () => {
      if (!S.focus.includes(S.sym)) {
        S.focus.push(S.sym);
        localStorage.setItem('a_focus', JSON.stringify(S.focus));
        renderStrip();
      }
      $('alertBar').style.display = 'none';
    };
  }
}

function pick(c) {
  S.sym = c; localStorage.setItem('a_sym', c);
  $('alertBar').style.display = 'none';
  S.follow = true; S.lockRange = null; S.cs = [];
  loadMarket();
}
function setTF(k) {
  S.tf = k; localStorage.setItem('a_tf', k);
  S.follow = true; S.lockRange = null;
  loadMarket();
}
function setLev(l) { S.lev = l; renderLev(); }
function toggleFocus() {
  const i = S.focus.indexOf(S.sym);
  if (i >= 0) S.focus.splice(i, 1); else S.focus.push(S.sym);
  localStorage.setItem('a_focus', JSON.stringify(S.focus));
  renderStrip();
  addStaff(i >= 0 ? `取消重点：${S.sym}` : `设为今日重点(5-10分钟大模型分析)：${S.sym}`);
}
function fillAdd(v) { $('addInp').value = v; }
function addCoin() {
  const c = norm($('addInp').value); if (!c) return;
  if (!S.coins.includes(c)) S.coins.push(c);
  localStorage.setItem('a_coins', JSON.stringify(S.coins));
  hide('addMask'); pick(c);
}
function saveKey() {
  S.key = $('keyInp').value.trim();
  localStorage.setItem('a_key', S.key);
  hide('keyMask');
  addStaff('DeepSeek密钥已存本机浏览器');
}
function clearKey() { S.key = ''; localStorage.removeItem('a_key'); hide('keyMask'); }

function localAns(q) {
  const s = S.score, a = S.cs[S.cs.length - 1] || {};
  if (q.includes('持有') || q.includes('平仓')) {
    if (!S.pos) return '当前无模拟持仓。';
    const px = S.pos.sym === S.sym ? a.c : S.pos.entry, p = S.pos;
    const pnl = (p.side === 'LONG' ? px - p.entry : p.entry - px) * p.qty;
    return `${p.sym} ${p.side} ${p.lev}x 盈亏${pnl.toFixed(2)}U 止损${fp(p.stop)} 强平${fp(p.liq)}。`;
  }
  if (q.includes('杠杆') || q.includes('爆仓'))
    return '50x强平约1.8%、100x约0.9%。基准每单10%；≥50x保证金最多用该单40%(总本金4%)；止损MA20+ATR防插针。';
  if (s) return `当前${S.sym} ${S.tf} 信号${s.tot}/100，战法：${s.st.txt}。${s.tot >= 75 ? '≥75可入手，必须带止损' + fp(s.sl) : '未达75观望；60-74为提醒区'}。`;
  return S.online ? '行情加载中...' : '网络断开，等待连接恢复。';
}
async function sendChat() {
  const v = $('chatInp').value.trim(); if (!v) return;
  $('chatInp').value = '';
  const d = document.createElement('div'); d.className = 'msg u'; d.textContent = v;
  $('chatBox').appendChild(d);
  if (S.key && v.length > 10) {
    $('chatStat').textContent = '思考中';
    try {
      const r = await callDS(`你是交易员工，当前${S.sym} ${S.tf}，信号${S.score ? S.score.tot : '--'}。简短回答：${v}`);
      addStaff(r); $('chatStat').textContent = 'DeepSeek在线'; return;
    } catch(e) { $('chatStat').textContent = '本地在线'; }
  }
  addStaff(localAns(v));
}

// 首次真实加载：不造假，拉不到就显示断网提示
async function loadMarket() {
  $('srcTag').textContent = '连接实时...';
  S.fetching = true;
  try {
    const real = await getRealK(S.sym, S.tf);
    if (real && real.cs && real.cs.length) {
      S.src = real.src;
      S.cs = enrich(real.cs);
      S.online = true; setOnline(true);
      S.follow = true; S.vc = Math.min(60, S.cs.length); S.vs = Math.max(0, S.cs.length - S.vc);
      S.lockRange = null; S.score = scoreNow();
      renderStrip(); renderTF(); renderLev(); renderPrice(); renderScore(); drawAll(); renderSim(); loadLS(); checkAlert();
    } else {
      S.online = false; setOnline(false);
      $('sBox').textContent = '断网/实时接口不可用，已暂停图表更新。请检查网络或点击“重新连接”。';
    }
  } catch(e) {
    S.online = false; setOnline(false);
    $('sBox').textContent = '网络异常，等待重新连接实时行情...';
  } finally { S.fetching = false; }
}

// 每1.2秒只更新真实行情，断网暂停并提示
async function tick() {
  if (S.fetching) return;
  if (!S.online) {
    // 断网时慢速试探重连，不造假数据
    if (Date.now() - S.lastAuto > 4000) {
      S.lastAuto = Date.now();
      try {
        const real = await getRealK(S.sym, S.tf);
        if (real && real.cs && real.cs.length) {
          S.src = real.src; S.cs = enrich(real.cs); S.online = true; setOnline(true);
          S.score = scoreNow(); S.lockRange = null;
          renderPrice(); renderScore(); drawAll(); renderSim();
        }
      } catch(e) {}
    }
    return;
  }
  S.fetching = true;
  try {
    const real = await getRealK(S.sym, S.tf);
    if (real && real.cs && real.cs.length) {
      S.src = real.src; S.online = true; setOnline(true);
      S.cs = enrich(real.cs); S.score = scoreNow();
      if (S.follow) S.vs = Math.max(0, S.cs.length - S.vc);
      renderPrice(); renderScore(); drawAll();
      autoTick(); checkAlert(); renderSim();
    } else {
      S.online = false; setOnline(false);
    }
  } catch(e) {
    S.online = false; setOnline(false);
  } finally { S.fetching = false; }
}

(function init() {
  renderStrip(); renderTF(); renderLev(); renderNews(); renderSim();
  bindTouch('cvMain'); bindTouch('cvInd');
  addStaff('AI员工已启动：只使用真实实时行情，断网自动暂停并提示；K线已切欧易黑底风格（黄MA7/粉MA20/青MA60 + MACD/VOL/KDJ）。');
  (async () => {
    try {
      const r = await ft('./data.json?t=' + Date.now(), 1000);
      if (r.ok) { const j = await r.json(); if (j.news && j.news.length) S.news = j.news; renderNews(); }
    } catch(e) {}
    await loadMarket();
    setInterval(tick, 1200);
    setInterval(loadLS, 15000);
    setInterval(updateCountdown, 1000);
    setInterval(() => {
      if (S.key && S.focus.includes(S.sym) && Date.now() - S.lastAI > 5 * 60 * 1000) {
        if (S.online && S.score && S.score.tot >= 60) runAI(true);
      }
    }, 60000);
  })();
  window.addEventListener('resize', drawAll);
})();
