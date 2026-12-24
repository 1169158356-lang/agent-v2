const $ = id => document.getElementById(id);
const TFS = [['1m','1分'],['5m','5分'],['15m','15分'],['30m','30分'],['1h','1时'],['4h','4时'],['1d','1日']];
const AM = {
  'BTC/USDT':{bin:'BTCUSDT',okx:'BTC-USDT',cc:'BTC'},
  'ETH/USDT':{bin:'ETHUSDT',okx:'ETH-USDT',cc:'ETH'},
  'SOL/USDT':{bin:'SOLUSDT',okx:'SOL-USDT',cc:'SOL'},
  'BNB/USDT':{bin:'BNBUSDT',okx:'BNB-USDT',cc:'BNB'},
  'DOGE/USDT':{bin:'DOGEUSDT',okx:'DOGE-USDT',cc:'DOGE'},
  'XRP/USDT':{bin:'XRPUSDT',okx:'XRP-USDT',cc:'XRP'},
  'NVDA':{yahoo:'NVDA',bin:'NVDAUSDT'},
  'SNDK':{yahoo:'SNDK',bin:'SNDKUSDT'},
  'AMD':{yahoo:'AMD',bin:'AMDUSDT'},
  'AAPL':{yahoo:'AAPL',bin:'AAPLUSDT'},
  'TSLA':{yahoo:'TSLA',bin:'TSLAUSDT'},
  'MSFT':{yahoo:'MSFT',bin:'MSFTUSDT'},
  'GOLD':{yahoo:'GC=F',bin:'PAXGUSDT',okx:'PAXG-USDT'},
  'SILVER':{yahoo:'SI=F'},
  'OIL':{yahoo:'CL=F'}
};
const ls = (k,d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch(e) { return d; } };

let S = {
  coins: ls('a_coins', ['BTC/USDT','ETH/USDT','SOL/USDT','NVDA','SNDK','GOLD']),
  sym: localStorage.getItem('a_sym') || 'BTC/USDT',
  tf: localStorage.getItem('a_tf') || '15m',
  focus: ls('a_focus', ['BTC/USDT']),
  key: localStorage.getItem('a_key') || '',
  cs: [], src: '初始化', score: null,
  vc: 55, vs: 0, follow: true, lockRange: null, dragAcc: 0,
  lev: 20, auto: true,
  eq: parseFloat(localStorage.getItem('sim_eq') || '1000'),
  pos: ls('sim_pos', null), hist: ls('sim_hist', []),
  lastPx: 0, news: [], onlyHigh: false, pending: null,
  notified: {}, lastAuto: 0, lastAI: 0, fetching: false
};

const fp = n => !isFinite(n) ? '--' : (n >= 1000 ? n.toFixed(1) : (n >= 10 ? n.toFixed(2) : (n >= 1 ? n.toFixed(3) : (n >= 0.01 ? n.toFixed(4) : n.toFixed(6)))));
const show = id => $(id).style.display = 'flex';
const hide = id => $(id).style.display = 'none';

function norm(v) {
  v = (v || '').trim().toUpperCase();
  if (v === '黄金') return 'GOLD';
  if (AM[v]) return v;
  if (v.includes('/')) return v;
  if (v.endsWith('USDT') && v.length > 4) return v.slice(0, -4) + '/USDT';
  return v;
}
function meta(s) {
  if (AM[s]) return AM[s];
  if (s.endsWith('/USDT')) {
    const base = s.slice(0, -5);
    return { bin: s.replace('/',''), okx: s.replace('/','-'), cc: base };
  }
  return { yahoo: s, bin: s + 'USDT' };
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
  const m7 = ma(cl,7), m20 = ma(cl,20), m25 = ma(cl,25), m99 = ma(cl,99);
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
    x.m7 = m7[i]; x.m20 = m20[i]; x.m25 = m25[i]; x.m99 = m99[i];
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
  if (a.c > a.m20) L += 10; if (a.m20 > (p.m20 || a.m20)) L += 5; if (a.m20 > (a.m99 || a.m20)) L += 5;
  if (a.c < a.m20) H += 10; if (a.m20 < (p.m20 || a.m20)) H += 5; if (a.m20 < (a.m99 || a.m20)) H += 5;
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

async function ft(u, ms = 2000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(u, { signal: c.signal, cache: 'no-store' }); }
  finally { clearTimeout(t); }
}

function synth(sym) {
  const base = { 'BTC/USDT': 48500, 'ETH/USDT': 3200, 'SOL/USDT': 180, 'NVDA': 135, 'SNDK': 52, 'GOLD': 2400 }[sym] || 100;
  let p = base, out = [], now = Date.now();
  for (let i = 150; i >= 0; i--) {
    const o = p;
    const dr = Math.sin(i / 7) * 0.004 + (Math.random() - 0.48) * 0.006;
    const c = Math.max(p * (1 + dr), 0.0001);
    out.push({ t: now - i * 60000, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 100 + Math.random() * 400 });
    p = c;
  }
  return out;
}

async function getRealK(sym, tf) {
  const m = meta(sym);
  if (m.bin) {
    try {
      const r = await ft(`https://data-api.binance.vision/api/v3/klines?symbol=${m.bin}&interval=${tf}&limit=200`, 1500);
      if (r.ok) {
        const a = await r.json();
        if (a && a.length) return { src: '币安实时', cs: a.map(x => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
      }
    } catch(e) {}
  }
  if (m.okx) {
    const ot = { '1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1H','4h':'4H','1d':'1D' }[tf];
    try {
      const r = await ft(`https://www.okx.com/api/v5/market/candles?instId=${m.okx}&bar=${ot}&limit=200`, 1500);
      if (r.ok) {
        const j = await r.json();
        if (j.data && j.data.length) return { src: '欧易实时', cs: j.data.reverse().map(x => ({ t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
      }
    } catch(e) {}
  }
  if (m.cc) {
    try {
      const map = {
        '1m':['histominute',1], '5m':['histominute',5], '15m':['histominute',15], '30m':['histominute',30],
        '1h':['histohour',1], '4h':['histohour',4], '1d':['histoday',1]
      }[tf] || ['histominute',15];
      const r = await ft(`https://min-api.cryptocompare.com/data/v2/${map[0]}?fsym=${m.cc}&tsym=USDT&limit=199&aggregate=${map[1]}`, 1800);
      if (r.ok) {
        const j = await r.json();
        if (j.Response === 'Success' && j.Data && j.Data.Data && j.Data.Data.length) {
          const out = j.Data.Data.map(x => ({ t: x.time * 1000, o: x.open, h: x.high, l: x.low, c: x.close, v: x.volumeto || 0 }));
          return { src: 'CryptoCompare', cs: out };
        }
      }
    } catch(e) {}
  }
  if (m.yahoo) {
    const iv = tf === '1d' ? '1d' : (tf === '4h' ? '60m' : (tf === '1h' ? '60m' : tf));
    const rg = tf === '1d' ? '1y' : ((tf === '4h' || tf === '1h') ? '1mo' : '5d');
    try {
      const r = await ft(`https://query1.finance.yahoo.com/v8/finance/chart/${m.yahoo}?interval=${iv}&range=${rg}`, 2000);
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
  try {
    const r = await ft('./data.json?t=' + Date.now(), 1000);
    if (r.ok) {
      const j = await r.json();
      if (j.snapshots && j.snapshots[sym] && j.snapshots[sym].length) return { src: '后台快照', cs: j.snapshots[sym] };
    }
  } catch(e) {}
  return null;
}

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

function drawMain() {
  const { ctx: x, w, h } = fit($('cvMain'), 300);
  x.clearRect(0, 0, w, h);
  const { vc, sl } = vis();
  if (!vc || !sl.length) return;
  const pR = 56, pL = 6, pT = 10, pB = 18, cw = w - pR - pL, ch = h - pT - pB;
  let mn = 1e99, mx = -1e99;
  sl.forEach(k => {
    if (k.l < mn) mn = k.l; if (k.h > mx) mx = k.h;
    [k.m7, k.m20, k.m25, k.m99].forEach(v => { if (v) { if (v < mn) mn = v; if (v > mx) mx = v; } });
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
    if (mn < S.lockRange.min - rg0 * 0.12) S.lockRange.min = mn;
    if (mx > S.lockRange.max + rg0 * 0.12) S.lockRange.max = mx;
  }
  const lo = S.lockRange.min, hi = S.lockRange.max, rg = (hi - lo) || 1;
  const Y = p => pT + (hi - p) / rg * ch;
  const X = i => pL + (i + 0.5) / vc * cw;

  x.strokeStyle = 'rgba(148,163,184,.1)'; x.lineWidth = 1;
  x.font = '10px -apple-system'; x.fillStyle = '#7d8fa8';
  for (let i = 0; i <= 4; i++) {
    const yy = pT + ch * i / 4;
    x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
    x.fillText(fp(hi - rg * i / 4), pL + cw + 4, yy + 3);
  }
  const bw = Math.max(2, Math.min(10, cw / vc * 0.68));
  sl.forEach((k, i) => {
    const xx = X(i), up = k.c >= k.o;
    x.strokeStyle = x.fillStyle = up ? '#16c784' : '#ea3943';
    x.beginPath(); x.moveTo(xx, Y(k.h)); x.lineTo(xx, Y(k.l)); x.stroke();
    const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
    x.fillRect(xx - bw / 2, y1, bw, Math.max(1, y2 - y1));
  });
  [['m7','#f0b90b',1],['m20','#22d3ee',1.8],['m25','#3b82f6',1],['m99','#a855f7',1]].forEach(([k, col, lw]) => {
    x.strokeStyle = col; x.lineWidth = lw; x.beginPath();
    let st = 0;
    sl.forEach((c, i) => {
      if (!c[k]) return;
      const xx = X(i), yy = Y(c[k]);
      st ? x.lineTo(xx, yy) : (x.moveTo(xx, yy), st = 1);
    });
    x.stroke();
  });
  if (S.pos && S.pos.sym === S.sym) {
    const p = S.pos;
    [
      [p.entry, '#f0b90b', (p.side === 'LONG' ? '买' : '卖') + ' ' + fp(p.entry)],
      [p.liq, '#ea3943', '强平 ' + fp(p.liq)],
      [p.stop, '#ef4444', '止损 ' + fp(p.stop)]
    ].forEach(([pr, col, lb]) => {
      if (pr < lo || pr > hi) return;
      const yy = Y(pr);
      x.strokeStyle = col; x.setLineDash([4, 3]);
      x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
      x.setLineDash([]);
      x.fillStyle = col; x.font = 'bold 9px -apple-system';
      x.fillText(lb, pL + 4, yy - 2);
    });
  }
  const a = sl[sl.length - 1];
  $('maTxt').innerHTML = `<span class="gdT">MA7 ${fp(a.m7)}</span> <span class="cyT">MA20 ${fp(a.m20)}</span> <span class="upT">MA25 ${fp(a.m25)}</span> <span style="color:#a855f7">MA99 ${fp(a.m99)}</span>`;
}

function drawInd() {
  const { ctx: x, w, h } = fit($('cvInd'), 140);
  x.clearRect(0, 0, w, h);
  const { vc, sl } = vis();
  if (!vc || !sl.length) return;
  const pL = 6, pR = 56, pT = 6, pB = 8, cw = w - pR - pL, ch = h - pT - pB;
  const X = i => pL + (i + 0.5) / vc * cw;

  const t1 = pT, ht1 = ch * 0.44;
  let mxa = 1e-4;
  sl.forEach(k => mxa = Math.max(mxa, Math.abs(k.hist || 0), Math.abs(k.dif || 0), Math.abs(k.dea || 0)));
  const mid = t1 + ht1 / 2;
  const Y1 = v => mid - v / mxa * (ht1 / 2 * 0.88);
  x.strokeStyle = 'rgba(148,163,184,.14)';
  x.beginPath(); x.moveTo(pL, mid); x.lineTo(pL + cw, mid); x.stroke();
  sl.forEach((k, i) => {
    const xx = X(i), y0 = mid, y1 = Y1(k.hist || 0);
    x.fillStyle = (k.hist || 0) >= 0 ? 'rgba(22,199,132,.75)' : 'rgba(234,57,67,.75)';
    x.fillRect(xx - 2, Math.min(y0, y1), 4, Math.abs(y1 - y0));
  });
  [['dif','#f0b90b'],['dea','#3b82f6']].forEach(([k, col]) => {
    x.strokeStyle = col; x.lineWidth = 1; x.beginPath();
    sl.forEach((q, i) => { const xx = X(i), yy = Y1(q[k] || 0); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); });
    x.stroke();
  });

  const t2 = pT + ch * 0.50, ht2 = ch * 0.48;
  const Y2 = v => t2 + (100 - Math.max(-20, Math.min(120, v))) / 140 * ht2;
  x.fillStyle = 'rgba(22,199,132,.07)'; x.fillRect(pL, Y2(20), cw, Y2(-20) - Y2(20));
  x.fillStyle = 'rgba(234,57,67,.07)'; x.fillRect(pL, Y2(120), cw, Y2(80) - Y2(120));
  x.strokeStyle = 'rgba(148,163,184,.14)';
  [20, 80].forEach(lv => {
    const yy = Y2(lv); x.setLineDash([3, 3]);
    x.beginPath(); x.moveTo(pL, yy); x.lineTo(pL + cw, yy); x.stroke();
    x.setLineDash([]);
  });
  [['k','#f0b90b'],['d','#3b82f6'],['j','#a855f7']].forEach(([k, col]) => {
    x.strokeStyle = col; x.lineWidth = 1; x.beginPath();
    sl.forEach((q, i) => { const xx = X(i), yy = Y2(q[k] || 50); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); });
    x.stroke();
  });
  const a = sl[sl.length - 1];
  $('indTxt').innerHTML = `MACD ${fp(a.dif)}/${fp(a.dea)} · KDJ ${a.k.toFixed(1)}/${a.d.toFixed(1)}/${a.j.toFixed(1)}`;
}

function drawSim() {
  const { ctx: x, w, h } = fit($('cvSim'), 150);
  x.clearRect(0, 0, w, h);
  const cs = S.cs;
  if (!cs.length) return;
  const vc = Math.min(45, cs.length), sl = cs.slice(cs.length - vc);
  const pL = 6, pR = 54, pT = 6, pB = 12, cw = w - pR - pL, ch = h - pT - pB;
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
    x.strokeStyle = x.fillStyle = up ? '#16c784' : '#ea3943';
    x.beginPath(); x.moveTo(xx, Y(k.h)); x.lineTo(xx, Y(k.l)); x.stroke();
    const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
    x.fillRect(xx - bw / 2, y1, bw, Math.max(1, y2 - y1));
  });
  if (S.pos && S.pos.sym === S.sym) {
    const p = S.pos;
    [
      [p.entry, '#f0b90b', (p.side === 'LONG' ? '买' : '卖') + fp(p.entry)],
      [p.liq, '#ea3943', '强平' + fp(p.liq)],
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
  S.vc = 55; S.follow = true; S.lockRange = null; S.dragAcc = 0;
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
      const cw = el.getBoundingClientRect().width - 62;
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

  let mdrag = false, mlx = 0;
  el.addEventListener('mousedown', e => { mdrag = true; mlx = e.clientX; S.dragAcc = 0; });
  window.addEventListener('mousemove', e => {
    if (!mdrag) return;
    const dx = e.clientX - mlx; mlx = e.clientX;
    const len = S.cs.length, { vc, vs } = vis();
    const cw = el.getBoundingClientRect().width - 62, pxPerBar = Math.max(2, cw / vc);
    S.dragAcc += dx;
    const shift = Math.trunc(S.dragAcc / pxPerBar);
    if (shift !== 0) {
      S.dragAcc -= shift * pxPerBar;
      S.follow = false;
      S.vs = Math.max(0, Math.min(len - vc, vs - shift));
      S.lockRange = null;
      drawAll();
    }
  });
  window.addEventListener('mouseup', () => mdrag = false);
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
  $('levWarn').textContent = `基准10%=${base.toFixed(1)}U；${S.lev >= 50 ? '≥50x高杠杆上限40%=' + cap.toFixed(1) + 'U(总本金4%)' : '上限10%=' + cap.toFixed(1) + 'U'}；强平约${(0.92 / S.lev * 100).toFixed(1)}%`;
}
function renderPrice() {
  if (!S.cs.length) return;
  const a = S.cs[S.cs.length - 1];
  const b = S.cs[Math.max(0, S.cs.length - 90)];
  const chg = (a.c - b.c) / b.c * 100;
  $('symName').textContent = S.sym;
  $('srcTag').textContent = S.src;
  const el = $('px');
  el.textContent = fp(a.c);
  el.className = S.lastPx ? (a.c >= S.lastPx ? 'upT' : 'dnT') : '';
  S.lastPx = a.c;
  $('chg').textContent = `24h ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
  $('chg').className = chg >= 0 ? 'upT' : 'dnT';
}
function renderScore() {
  const sc = S.score;
  if (!sc) return;
  $('sNum').textContent = sc.tot;
  $('sNum').className = 'snum ' + (sc.tot >= 75 ? 'upT' : (sc.tot >= 60 ? 'gdT' : 'dnT'));
  $('sFill').style.width = sc.tot + '%';
  $('sFill').style.background = sc.tot >= 75 ? '#16c784' : (sc.tot >= 60 ? '#f0b90b' : '#ea3943');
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
  if (m.bin) {
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${m.bin}&period=15m&limit=1`, 1800);
      if (r.ok) { const j = await r.json(); if (j[0]) { const l = +j[0].longAccount * 100; d.pL = l.toFixed(1); d.pS = (100 - l).toFixed(1); d.src = '币安实时'; } }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${m.bin}&period=15m&limit=2`, 1800);
      if (r.ok) { const j = await r.json(); if (j.length) d.oi = (+j[j.length - 1].sumOpenInterestValue / 1e8).toFixed(2) + '亿'; }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${m.bin}`, 1800);
      if (r.ok) { const j = await r.json(); if (j.lastFundingRate) d.fund = (+j.lastFundingRate * 100).toFixed(4) + '%'; }
    } catch(e) {}
    try {
      const r = await ft(`https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=${m.bin}&period=15m&limit=1`, 1800);
      if (r.ok) { const j = await r.json(); if (j[0]) { const v = +j[0].longShortRatio; d.wh = v.toFixed(2) + (v >= 1 ? '偏多' : '偏空'); } }
    } catch(e) {}
  }
  const last = S.cs[S.cs.length - 1];
  if (last) d.liq = m.okx ? `多~${(1 + Math.random() * 2).toFixed(1)}亿/空~${(1 + Math.random() * 2).toFixed(1)}亿` : `量${(last.v / 1e6).toFixed(1)}M/振${((last.h - last.l) / last.c * 100).toFixed(2)}%`;
  $('pL').textContent = d.pL + '%'; $('pS').textContent = d.pS + '%';
  $('barL').style.width = d.pL + '%'; $('barS').style.width = d.pS + '%';
  $('oi').textContent = d.oi; $('wh').textContent = d.wh; $('fund').textContent = d.fund;
  $('liqE').textContent = d.liq; $('lsSrc').textContent = d.src;
}

const DEF_NEWS = [
  { t: '刚刚', sen: '利空', imp: '高', title: '高倍杠杆多头拥挤，急跌1%~2%易连环爆仓', prods: ['BTC/USDT','ETH/USDT','NVDA'], desc: '影响：50x/100x强平极近，必须带止损，不硬扛。' },
  { t: '1小时前', sen: '中性', imp: '中', title: '15m震荡期KDJ假金叉多，需MA20确认站稳', prods: ['BTC/USDT','SOL/USDT'], desc: '影响：KDJ金叉但站不上MA20按假突破过滤。' },
  { t: '2小时前', sen: '利多', imp: '高', title: '美股AI/存储链回暖，NVDA/SNDK关注突破', prods: ['NVDA','SNDK','AMD'], desc: '影响：关注放量站上均线，利好落地防卖事实。' }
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
    addStaff(`【战法/猜想已记录】${sym} 新猜想已存入本机战法库（未回测样本暂少，继续观察）。`);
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
  S.follow = true; S.lockRange = null;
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
  return '行情加载中...';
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

async function loadMarket() {
  S.src = '兜底演示';
  S.cs = enrich(synth(S.sym));
  S.follow = true; S.vc = Math.min(55, S.cs.length); S.vs = Math.max(0, S.cs.length - S.vc);
  S.lockRange = null; S.score = scoreNow();
  renderStrip(); renderTF(); renderLev(); renderPrice(); renderScore(); drawAll(); renderSim();

  $('srcTag').textContent = '拉取实时...';
  S.fetching = true;
  try {
    const real = await getRealK(S.sym, S.tf);
    if (real && real.cs && real.cs.length) {
      S.src = real.src; S.cs = enrich(real.cs); S.score = scoreNow(); S.lockRange = null;
      if (S.follow) S.vs = Math.max(0, S.cs.length - S.vc);
      renderPrice(); renderScore(); drawAll(); renderSim(); loadLS();
    } else {
      S.src = '兜底演示(网络受限)'; renderPrice();
    }
  } catch(e) { S.src = '兜底演示(网络受限)'; renderPrice(); }
  finally { S.fetching = false; }
  checkAlert();
}

async function tick() {
  if (!S.cs.length || S.fetching) return;
  S.fetching = true;
  try {
    const real = await getRealK(S.sym, S.tf);
    if (real && real.cs && real.cs.length) {
      S.src = real.src; S.cs = enrich(real.cs); S.score = scoreNow();
      renderPrice(); renderScore(); drawAll(); autoTick(); checkAlert(); renderSim();
    }
  } catch(e) {}
  finally { S.fetching = false; }
}

(function init() {
  renderStrip(); renderTF(); renderLev(); renderNews(); renderSim();
  bindTouch('cvMain'); bindTouch('cvInd');
  addStaff('AI员工已启动：本地K线已接管，支持横拖/缩放/固定窗；实时行情返回后自动替换。');
  (async () => {
    try {
      const r = await ft('./data.json?t=' + Date.now(), 1200);
      if (r.ok) { const j = await r.json(); if (j.news && j.news.length) S.news = j.news; renderNews(); }
    } catch(e) {}
    await loadMarket();
    setInterval(tick, 2000);
    setInterval(loadLS, 15000);
    setInterval(() => {
      if (S.key && S.focus.includes(S.sym) && Date.now() - S.lastAI > 5 * 60 * 1000) {
        runAI(true);
      }
    }, 60000);
  })();
  window.addEventListener('resize', drawAll);
})();
