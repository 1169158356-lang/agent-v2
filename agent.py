# -*- coding: utf-8 -*-
"""
多模型行情分析智能体（GitHub Actions 自动运行版）
⚠️ 仅供研究学习，禁止直接上实盘
"""
import json
import os
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path

import ccxt
import httpx

# ---------------- 配置 ----------------
SYMBOLS = [s.strip() for s in os.getenv("SYMBOLS", "BTC/USDT,ETH/USDT").split(",") if s.strip()]
TIMEFRAME = os.getenv("TIMEFRAME", "15m")
LIMIT = int(os.getenv("LIMIT", "120"))
SCORING_THRESHOLD = float(os.getenv("SCORING_THRESHOLD", "2.0"))
MIN_INTERVAL_SECONDS = int(os.getenv("MIN_INTERVAL_SECONDS", "600"))
MAX_POSITION_PCT = float(os.getenv("MAX_POSITION_PCT", "20"))
MAX_LEVERAGE = float(os.getenv("MAX_LEVERAGE", "3"))
DEFAULT_POSITION_PCT = float(os.getenv("DEFAULT_POSITION_PCT", "10"))
DEFAULT_LEVERAGE = float(os.getenv("DEFAULT_LEVERAGE", "1"))
HISTORY_LIMIT = int(os.getenv("HISTORY_LIMIT", "300"))
WINDOW_SIZE = int(os.getenv("WINDOW_SIZE", "100"))
VAL_STEP = int(os.getenv("VAL_STEP", "15"))
FORWARD_BARS = int(os.getenv("FORWARD_BARS", "5"))
DIR_THRESHOLD = float(os.getenv("DIR_THRESHOLD", "0.001"))
MAX_CANDIDATES = int(os.getenv("MAX_CANDIDATES", "5"))
MIN_ACCURACY = float(os.getenv("MIN_ACCURACY", "0.55"))
VAL_CACHE_TTL = int(os.getenv("VAL_CACHE_TTL", "86400"))

DB_PATH = Path("data/agent.db")
WEB_DIR = Path("docs")
WEB_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

MODELS = []
if os.getenv("DEEPSEEK_API_KEY"):
    MODELS.append({
        "name": "deepseek",
        "url": "https://api.deepseek.com/v1/chat/completions",
        "model": os.getenv("DEEPSEEK_MODEL", "deepseek-chat"),
        "key": os.getenv("DEEPSEEK_API_KEY", ""),
        "weight": 1.0,
    })
if os.getenv("DASHSCOPE_API_KEY"):
    MODELS.append({
        "name": "qwen",
        "url": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        "model": os.getenv("QWEN_MODEL", "qwen-plus"),
        "key": os.getenv("DASHSCOPE_API_KEY", ""),
        "weight": 1.2,
    })

# ---------------- 数据库 ----------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS trade_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    trigger_reason TEXT,
    model_outputs TEXT,
    total_score REAL,
    final_decision TEXT,
    risk_passed INTEGER,
    risk_reason TEXT,
    entry_price REAL,
    stop_loss REAL,
    take_profit REAL,
    position_pct REAL,
    leverage REAL,
    intraday_only INTEGER
);
CREATE TABLE IF NOT EXISTS idea_library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    symbol TEXT,
    timeframe TEXT,
    source_model TEXT,
    idea TEXT NOT NULL,
    status TEXT DEFAULT 'UNBACKTESTED',
    note TEXT DEFAULT '猜想未回测，不可实盘',
    used_in_live INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS validation_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT,
    total_candidates INTEGER,
    evaluated INTEGER,
    valid_predictions INTEGER,
    hits INTEGER,
    accuracy REAL,
    per_model_json TEXT,
    details_json TEXT,
    report TEXT
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""

conn = sqlite3.connect(DB_PATH)
conn.row_factory = sqlite3.Row
conn.executescript(SCHEMA)
conn.commit()


def get_meta(key):
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def set_meta(key, value):
    conn.execute("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)", (key, str(value)))
    conn.commit()


# ---------------- 行情与指标 ----------------
def fetch_ohlcv(symbol, limit):
    ex_ids = [os.getenv("EXCHANGE", "okx"), "okx", "bybit", "gateio", "kucoin", "binance"]
    last_err = None
    for ex_id in dict.fromkeys(ex_ids):
        try:
            ex_cls = getattr(ccxt, ex_id, None)
            if not ex_cls:
                continue
            ex = ex_cls({"enableRateLimit": True, "timeout": 20000})
            data = ex.fetch_ohlcv(symbol, timeframe=TIMEFRAME, limit=limit)
            if data:
                print(f"[{ex_id}] {symbol} 拉取到 {len(data)} 根K线")
                return data
        except Exception as e:
            last_err = e
            print(f"[{ex_id}] {symbol} 失败: {e}")
    raise RuntimeError(f"{symbol} 拉取行情失败: {last_err}")


def ema(values, span):
    alpha = 2.0 / (span + 1)
    out = []
    prev = values[0]
    for v in values:
        prev = v if not out else prev + alpha * (v - prev)
        out.append(prev)
    return out


def compute_indicators(ohlcv):
    rows = []
    for ts, o, h, l, c, v in ohlcv:
        rows.append({
            "ts": ts,
            "dt": datetime.utcfromtimestamp(ts / 1000).strftime("%m-%d %H:%M"),
            "open": float(o), "high": float(h), "low": float(l),
            "close": float(c), "volume": float(v),
        })
    closes = [r["close"] for r in rows]
    highs = [r["high"] for r in rows]
    lows = [r["low"] for r in rows]

    ema12 = ema(closes, 12)
    ema26 = ema(closes, 26)
    macd = [a - b for a, b in zip(ema12, ema26)]
    signal = ema(macd, 9)
    hist = [m - s for m, s in zip(macd, signal)]

    k_list, d_list, j_list = [], [], []
    k_prev, d_prev = 50.0, 50.0
    for i in range(len(rows)):
        start = max(0, i - 8)
        low_min = min(lows[start:i + 1])
        high_max = max(highs[start:i + 1])
        rsv = 50.0 if high_max == low_min else (closes[i] - low_min) / (high_max - low_min) * 100
        k_prev = k_prev * (2 / 3) + rsv * (1 / 3)
        d_prev = d_prev * (2 / 3) + k_prev * (1 / 3)
        j_prev = 3 * k_prev - 2 * d_prev
        k_list.append(k_prev)
        d_list.append(d_prev)
        j_list.append(j_prev)

    atr_list = []
    trs = []
    for i in range(len(rows)):
        if i == 0:
            tr = highs[i] - lows[i]
        else:
            tr = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
        trs.append(tr)
        start = max(0, i - 13)
        atr_list.append(sum(trs[start:i + 1]) / (i - start + 1))

    for i, r in enumerate(rows):
        r["macd"] = macd[i]
        r["signal"] = signal[i]
        r["hist"] = hist[i]
        r["k"] = k_list[i]
        r["d"] = d_list[i]
        r["j"] = j_list[i]
        r["atr"] = atr_list[i]
    return rows


def detect_candidate(rows):
    if len(rows) < 30:
        return None
    i, p = -1, -2
    reasons = []
    if rows[p]["macd"] <= rows[p]["signal"] and rows[i]["macd"] > rows[i]["signal"]:
        reasons.append("MACD金叉")
    elif rows[p]["macd"] >= rows[p]["signal"] and rows[i]["macd"] < rows[i]["signal"]:
        reasons.append("MACD死叉")

    if rows[p]["k"] <= rows[p]["d"] and rows[i]["k"] > rows[i]["d"] and rows[i]["k"] < 30:
        reasons.append("KDJ超卖区金叉")
    elif rows[p]["k"] >= rows[p]["d"] and rows[i]["k"] < rows[i]["d"] and rows[i]["k"] > 70:
        reasons.append("KDJ超买区死叉")

    if not reasons:
        return None
    direction = "LONG" if any("金叉" in x for x in reasons) else "SHORT"
    return {"reasons": reasons, "direction_hint": direction}


def build_prompt(symbol, rows, cand):
    last = rows[-1]
    recent = rows[-30:]
    kline_lines = "\n".join(
        f"{r['dt']} O={r['open']:.4f} H={r['high']:.4f} L={r['low']:.4f} C={r['close']:.4f} V={r['volume']:.2f}"
        for r in recent
    )
    return f"""你是一名加密货币行情分析助手。请基于以下K线与技术指标评估当前信号。

【行情】交易对：{symbol} 周期：{TIMEFRAME} 当前价格：{last['close']:.6f}

【最近30根K线】
{kline_lines}

【技术指标】
MACD={last['macd']:.6f} Signal={last['signal']:.6f} Hist={last['hist']:.6f}
KDJ-K={last['k']:.2f} KDJ-D={last['d']:.2f} KDJ-J={last['j']:.2f}
ATR(14)={last['atr']:.6f}

【触发原因】{", ".join(cand['reasons'])} 方向提示：{cand['direction_hint']}

请严格按以下四段输出，不要输出其他文字：
【信号评估】
（看多/看空/观望；置信度：高/中/低；一句说明）
【风险提示】
（主要风险点）
【新猜想】
（任何新想法，必须标注：猜想未回测，不可实盘）
【判断依据】
（具体依据）
"""


# ---------------- 大模型 ----------------
def call_models(prompt):
    if not MODELS:
        print("没有可用模型：请检查 DEEPSEEK_API_KEY 环境变量")
        return []
    out = []
    with httpx.Client(timeout=90.0) as client:
        for m in MODELS:
            try:
                resp = client.post(
                    m["url"],
                    headers={"Authorization": f"Bearer {m['key']}", "Content-Type": "application/json"},
                    json={
                        "model": m["model"],
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.3,
                        "max_tokens": 1500,
                    },
                )
                resp.raise_for_status()
                content = resp.json()["choices"][0]["message"]["content"]
                out.append({"model": m["name"], "ok": True, "content": content})
            except Exception as e:
                print(f"模型 {m['name']} 失败: {e}")
                out.append({"model": m["name"], "ok": False, "error": str(e)})
    return out


ALIAS_MAP = {
    "信号评估": "信号评估", "本次信号评估": "信号评估", "信号评价": "信号评估",
    "风险提示": "风险提示", "风险警示": "风险提示",
    "新猜想": "新猜想", "新猜想板块": "新猜想", "猜想": "新猜想",
    "判断依据": "判断依据", "决策依据": "判断依据", "依据": "判断依据",
}
SECTION_KEYS = ["信号评估", "风险提示", "新猜想", "判断依据"]


def map_key(k):
    k = k.strip()
    if k in ALIAS_MAP:
        return ALIAS_MAP[k]
    for alias, canon in ALIAS_MAP.items():
        if alias in k or k in alias:
            return canon
    return ""


def parse_sections(text):
    result = {k: "" for k in SECTION_KEYS}
    if not text:
        return result
    matches = list(re.finditer(r"【([^】\n]{1,20})】", text))
    if matches:
        for i, m in enumerate(matches):
            end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            canon = map_key(m.group(1))
            if canon:
                result[canon] = text[m.end():end].strip()
        if any(result.values()):
            return result
    return result


BULL_STRONG = ["强烈看多", "强烈看涨", "强烈买入", "强多头"]
BEAR_STRONG = ["强烈看空", "强烈看跌", "强烈卖出", "强空头"]
BULL_KW = ["看多", "看涨", "买入", "做多", "多头", "上涨"]
BEAR_KW = ["看空", "看跌", "卖出", "做空", "空头", "下跌"]
NEUTRAL_KW = ["观望", "中性", "震荡", "不操作", "等待", "谨慎"]


def score_eval(text):
    if not text:
        return 0.0
    if any(k in text for k in BULL_STRONG):
        return 3.0
    if any(k in text for k in BEAR_STRONG):
        return -3.0
    bull = sum(text.count(k) for k in BULL_KW)
    bear = sum(text.count(k) for k in BEAR_KW)
    neutral = sum(text.count(k) for k in NEUTRAL_KW)
    if bull > bear and bull > neutral:
        return 2.0
    if bear > bull and bear > neutral:
        return -2.0
    return 0.0


def aggregate(scores):
    weights = {m["name"]: m["weight"] for m in MODELS}
    total = sum(s * weights.get(n, 1.0) for n, s in scores)
    if total >= SCORING_THRESHOLD:
        return total, "LONG"
    if total <= -SCORING_THRESHOLD:
        return total, "SHORT"
    return total, "WAIT"


# ---------------- 风控与信号 ----------------
def build_signal(symbol, side, rows):
    close = rows[-1]["close"]
    atr = rows[-1]["atr"] if rows[-1]["atr"] > 0 else close * 0.01
    if side == "LONG":
        sl = close - 2 * atr
        tp = close + 3 * atr
    else:
        sl = close + 2 * atr
        tp = close - 3 * atr
    return {
        "symbol": symbol,
        "side": side,
        "entry": round(close, 6),
        "stop_loss": round(sl, 6),
        "take_profit": round(tp, 6),
        "position_pct": DEFAULT_POSITION_PCT,
        "leverage": DEFAULT_LEVERAGE,
        "intraday_only": True,
    }


def check_risk(sig):
    sl, entry, side = sig.get("stop_loss"), sig.get("entry"), sig.get("side")
    if not sl or not entry:
        return False, "R1 缺少止损或入场价"
    if side == "LONG" and sl >= entry:
        return False, "R1 多头止损必须低于入场价"
    if side == "SHORT" and sl <= entry:
        return False, "R1 空头止损必须高于入场价"
    if not (0 < sig.get("position_pct", 0) <= MAX_POSITION_PCT):
        return False, f"R2 仓位超出上限 {MAX_POSITION_PCT}%（禁止梭哈）"
    if not (1 <= sig.get("leverage", 1) <= MAX_LEVERAGE):
        return False, f"R3 杠杆超出上限 {MAX_LEVERAGE}x"
    sig["intraday_only"] = True
    return True, "风控通过"


# ---------------- 历史验证 ----------------
def actual_dir(ret):
    if ret > DIR_THRESHOLD:
        return "LONG"
    if ret < -DIR_THRESHOLD:
        return "SHORT"
    return "WAIT"


def validate_symbol(symbol):
    ohlcv = fetch_ohlcv(symbol, HISTORY_LIMIT)
    rows_full = compute_indicators(ohlcv)
    n = len(rows_full)
    candidates = []
    for i in range(WINDOW_SIZE, n - FORWARD_BARS, VAL_STEP):
        window = rows_full[:i + 1]
        cand = detect_candidate(window)
        if not cand:
            continue
        cur = rows_full[i]["close"]
        fut = rows_full[i + FORWARD_BARS]["close"]
        ret = (fut - cur) / cur if cur else 0
        candidates.append({
            "idx": i, "window": window, "cand": cand,
            "actual": actual_dir(ret), "ret": ret,
        })
    if len(candidates) > MAX_CANDIDATES:
        stride = len(candidates) / MAX_CANDIDATES
        candidates = [candidates[int(k * stride)] for k in range(MAX_CANDIDATES)]

    records, per_hits, per_total = [], {}, {}
    for c in candidates:
        prompt = build_prompt(symbol, c["window"], c["cand"])
        results = call_models(prompt)
        scores = []
        for r in results:
            if not r["ok"]:
                continue
            sec = parse_sections(r["content"])
            sc = score_eval(sec.get("信号评估", ""))
            scores.append((r["model"], sc))
            pred = "LONG" if sc > 0 else ("SHORT" if sc < 0 else "WAIT")
            if pred != "WAIT" and c["actual"] != "WAIT":
                per_total[r["model"]] = per_total.get(r["model"], 0) + 1
                if pred == c["actual"]:
                    per_hits[r["model"]] = per_hits.get(r["model"], 0) + 1
        if not scores:
            continue
        total, decision = aggregate(scores)
        records.append({
            "idx": c["idx"], "actual": c["actual"], "ret": round(c["ret"], 6),
            "decision": decision, "total_score": round(total, 2),
            "hit": decision != "WAIT" and c["actual"] != "WAIT" and decision == c["actual"],
        })

    valid = [r for r in records if r["decision"] != "WAIT" and r["actual"] != "WAIT"]
    hits = sum(1 for r in valid if r["hit"])
    accuracy = (hits / len(valid)) if valid else None
    per_acc = {m: round(per_hits.get(m, 0) / per_total[m], 4) for m in per_total if per_total[m] > 0}
    report = f"历史验证 [{symbol}] 候选={len(candidates)} 有效预测={len(valid)} 命中={hits} 准确率={accuracy if accuracy is not None else 'N/A'}"

    conn.execute(
        """INSERT INTO validation_runs
        (created_at,symbol,timeframe,total_candidates,evaluated,valid_predictions,hits,accuracy,per_model_json,details_json,report)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        (
            datetime.now().isoformat(timespec="seconds"), symbol, TIMEFRAME,
            len(candidates), len(records), len(valid), hits, accuracy,
            json.dumps(per_acc, ensure_ascii=False),
            json.dumps(records, ensure_ascii=False), report,
        ),
    )
    conn.commit()
    print(report)
    return {"accuracy": accuracy, "evaluated": len(records), "hits": hits}


def get_validation(symbol):
    ts_key = f"val_ts_{symbol}"
    last_ts = get_meta(ts_key)
    if last_ts and time.time() - float(last_ts) < VAL_CACHE_TTL:
        row = conn.execute(
            "SELECT accuracy,evaluated,hits FROM validation_runs WHERE symbol=? ORDER BY id DESC LIMIT 1",
            (symbol,),
        ).fetchone()
        if row:
            return {"accuracy": row["accuracy"], "evaluated": row["evaluated"], "hits": row["hits"]}
    try:
        res = validate_symbol(symbol)
        set_meta(ts_key, time.time())
        return res
    except Exception as e:
        print(f"历史验证失败: {e}")
        return {"error": str(e)}


def combine(raw_decision, val):
    if raw_decision == "WAIT":
        return "WAIT", "当下打分决策为 WAIT", "LOW"
    if not val or "error" in val:
        return "WAIT", f"历史验证不可用({val.get('error') if val else '无'})，拒绝执行", "LOW"
    acc = val.get("accuracy")
    if acc is None:
        return "WAIT", "历史验证无有效样本，拒绝执行", "LOW"
    if acc < MIN_ACCURACY:
        return "WAIT", f"历史准确率 {acc:.2%} < 阈值 {MIN_ACCURACY:.2%}，降级观望", "LOW"
    conf = "HIGH" if acc >= 0.65 else "MEDIUM"
    return raw_decision, f"历史准确率 {acc:.2%}（≥{MIN_ACCURACY:.2%}），置信度 {conf}", conf


# ---------------- 主流程 ----------------
def scan_symbol(symbol):
    ohlcv = fetch_ohlcv(symbol, LIMIT)
    rows = compute_indicators(ohlcv)
    cand = detect_candidate(rows)
    if not cand:
        print(f"[{symbol}] 无候选信号")
        return

    reasons = ",".join(cand["reasons"])
    print(f"[{symbol}] 触发候选: {reasons}")

    last_llm = get_meta("last_llm_ts")
    if last_llm and time.time() - float(last_llm) < MIN_INTERVAL_SECONDS:
        print(f"[{symbol}] 距上次调用不足10分钟，跳过")
        return

    set_meta("last_llm_ts", time.time())
    prompt = build_prompt(symbol, rows, cand)
    results = call_models(prompt)

    scores, payload = [], []
    for r in results:
        if not r["ok"]:
            payload.append({"model": r["model"], "ok": False, "error": r.get("error", "")})
            continue
        sec = parse_sections(r["content"])
        sc = score_eval(sec.get("信号评估", ""))
        scores.append((r["model"], sc))
        payload.append({"model": r["model"], "ok": True, "direction_score": sc, "sections": sec})
        idea = sec.get("新猜想", "").strip()
        if idea:
            conn.execute(
                "INSERT INTO idea_library(created_at,symbol,timeframe,source_model,idea,status,note,used_in_live) VALUES(?,?,?,?,?,'UNBACKTESTED','猜想未回测，不可实盘',0)",
                (datetime.now().isoformat(timespec="seconds"), symbol, TIMEFRAME, r["model"], idea),
            )
            conn.commit()

    if not scores:
        print(f"[{symbol}] 所有模型均失败")
        return

    total, raw_decision = aggregate(scores)
    val = get_validation(symbol)
    final_decision, reason, conf = combine(raw_decision, val)

    sig = None
    risk_passed, risk_reason = False, ""
    if final_decision == "WAIT":
        risk_reason = reason
    else:
        sig = build_signal(symbol, final_decision, rows)
        risk_passed, risk_reason = check_risk(sig)

    payload.append({
        "__summary__": {
            "raw_decision": raw_decision,
            "raw_score": total,
            "final_decision": final_decision,
            "combined_reason": reason,
            "confidence": conf,
            "validation_accuracy": val.get("accuracy") if val else None,
        }
    })

    conn.execute(
        """INSERT INTO trade_logs
        (created_at,symbol,timeframe,trigger_reason,model_outputs,total_score,final_decision,risk_passed,risk_reason,entry_price,stop_loss,take_profit,position_pct,leverage,intraday_only)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            datetime.now().isoformat(timespec="seconds"), symbol, TIMEFRAME, reasons,
            json.dumps(payload, ensure_ascii=False), total, final_decision,
            1 if risk_passed else 0, risk_reason,
            sig.get("entry") if sig else None, sig.get("stop_loss") if sig else None,
            sig.get("take_profit") if sig else None,
            sig.get("position_pct") if sig else None, sig.get("leverage") if sig else None,
            1 if sig else 0,
        ),
    )
    conn.commit()
    print(f"[{symbol}] 原始={raw_decision}({total:+.2f}) 最终={final_decision} 理由={reason} 风控={risk_passed}:{risk_reason}")


# ---------------- 导出网页数据 ----------------
HTML_PAGE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>行情分析智能体</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:12px}
.warn{background:#7f1d1d;color:#fecaca;padding:10px;border-radius:8px;font-size:14px;margin-bottom:12px;text-align:center;font-weight:bold}
h1{font-size:18px;margin:8px 0}
h2{font-size:16px;margin:16px 0 8px;color:#93c5fd}
.card{background:#1e293b;border-radius:10px;padding:12px;margin-bottom:10px;border:1px solid #334155}
.row{display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:13px}
.tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:bold}
.long{background:#166534;color:#86efac}.short{background:#7f1d1d;color:#fca5a5}.wait{background:#334155;color:#cbd5e1}
.high{background:#166534;color:#86efac}.medium{background:#854d0e;color:#fde047}.low{background:#334155;color:#cbd5e1}
.ok{background:#166534;color:#86efac}.bad{background:#7f1d1d;color:#fca5a5}
.muted{color:#94a3b8;font-size:12px}
.idea-warn{background:#991b1b;color:#fff;padding:2px 6px;border-radius:4px;font-size:11px}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.5;margin:4px 0;color:#cbd5e1}
details{margin-top:6px}
summary{cursor:pointer;color:#93c5fd;font-size:13px}
</style>
</head>
<body>
<div class="warn">⚠️ 本系统仅输出分析结果，禁止直接上实盘</div>
<h1>多模型行情分析智能体</h1>
<div class="muted" id="meta">加载中...</div>
<h2>📊 交易日志</h2>
<div id="logs"></div>
<h2>💡 猜想库（均未回测）</h2>
<div id="ideas"></div>
<h2>🧪 历史验证</h2>
<div id="validations"></div>
<script>
const cls = v => v==="LONG"?"long":v==="SHORT"?"short":"wait";
const cconf = v => v==="HIGH"?"high":v==="MEDIUM"?"medium":"low";
function esc(s){return String(s||"").replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
async function load(){
  try{
    const r = await fetch("./data.json?t="+Date.now());
    const d = await r.json();
    document.getElementById("meta").textContent =
      `更新时间: ${d.updated_at} | 交易对: ${d.symbols.join(", ")} | 周期: ${d.timeframe} | 模型: ${d.models.join(", ")}`;
    const logsEl = document.getElementById("logs");
    logsEl.innerHTML = d.logs.length ? d.logs.map(x=>{
      const sum = (x.model_outputs||[]).find(o=>o.__summary__)?.__summary__ || {};
      const modelsHtml = (x.model_outputs||[]).filter(o=>o.model).map(o=>{
        const sec = o.sections || {};
        return `<div class="card" style="background:#0f172a"><b>${esc(o.model)}</b>（分数 ${o.direction_score??"-"}）
          ${sec["信号评估"]?`<div><b>信号评估：</b><pre>${esc(sec["信号评估"])}</pre></div>`:""}
          ${sec["风险提示"]?`<div><b>风险提示：</b><pre>${esc(sec["风险提示"])}</pre></div>`:""}
          ${sec["新猜想"]?`<div><b>新猜想：</b><pre>${esc(sec["新猜想"])}</pre></div>`:""}
          ${sec["判断依据"]?`<div><b>判断依据：</b><pre>${esc(sec["判断依据"])}</pre></div>`:""}
        </div>`;
      }).join("");
      return `<div class="card">
        <div class="row"><b>${esc(x.symbol)} ${esc(x.timeframe)}</b><span class="muted">${esc(x.created_at)}</span></div>
        <div class="row" style="margin-top:6px">
          <span class="tag ${cls(x.final_decision)}">${esc(x.final_decision)}</span>
          <span>分数 ${Number(x.total_score).toFixed(2)}</span>
          <span class="tag ${cconf(sum.confidence)}">置信度 ${esc(sum.confidence||"-")}</span>
          <span class="tag ${x.risk_passed?"ok":"bad"}">风控${x.risk_passed?"通过":"拒绝"}</span>
        </div>
        <div class="muted" style="margin-top:6px">触发: ${esc(x.trigger_reason)}</div>
        <div class="muted">理由: ${esc(sum.combined_reason||x.risk_reason||"")}</div>
        <details><summary>查看各模型四段输出</summary>${modelsHtml||'<div class="muted">无详情</div>'}</details>
      </div>`;
    }).join("") : '<div class="muted">暂无日志</div>';
    const ideasEl = document.getElementById("ideas");
    ideasEl.innerHTML = d.ideas.length ? d.ideas.map(i=>`
      <div class="card">
        <div class="row"><b>${esc(i.symbol)}</b><span class="muted">${esc(i.created_at)} · ${esc(i.source_model)}</span></div>
        <div style="margin-top:6px"><span class="idea-warn">⚠️ ${esc(i.note)}</span></div>
        <pre>${esc(i.idea)}</pre>
      </div>`).join("") : '<div class="muted">暂无猜想</div>';
    const valEl = document.getElementById("validations");
    valEl.innerHTML = d.validations.length ? d.validations.map(v=>`
      <div class="card">
        <div class="row"><b>${esc(v.symbol)}</b><span class="muted">${esc(v.created_at)}</span></div>
        <div style="font-size:24px;font-weight:bold;margin:6px 0">${v.accuracy!=null?(v.accuracy*100).toFixed(1)+"%":"N/A"}</div>
        <div class="muted">候选 ${v.total_candidates} | 有效预测 ${v.valid_predictions} | 命中 ${v.hits}</div>
        <pre>${esc(v.report)}</pre>
      </div>`).join("") : '<div class="muted">暂无验证记录</div>';
  }catch(e){
    document.getElementById("meta").textContent = "加载失败: " + e;
  }
}
load();
setInterval(load, 30000);
</script>
</body>
</html>
"""


def export_web_data():
    logs = [dict(r) for r in conn.execute("SELECT * FROM trade_logs ORDER BY id DESC LIMIT 50").fetchall()]
    for d in logs:
        try:
            d["model_outputs"] = json.loads(d.get("model_outputs") or "[]")
        except Exception:
            d["model_outputs"] = []
    ideas = [dict(r) for r in conn.execute("SELECT * FROM idea_library ORDER BY id DESC LIMIT 100").fetchall()]
    vals = []
    for r in conn.execute("SELECT * FROM validation_runs ORDER BY id DESC LIMIT 20").fetchall():
        d = dict(r)
        try:
            d["per_model_accuracy"] = json.loads(d.pop("per_model_json") or "{}")
        except Exception:
            d["per_model_accuracy"] = {}
        try:
            d["records"] = json.loads(d.pop("details_json") or "[]")
        except Exception:
            d["records"] = []
        vals.append(d)
    data = {
        "updated_at": datetime.now().isoformat(timespec="seconds"),
        "symbols": SYMBOLS,
        "timeframe": TIMEFRAME,
        "models": [m["name"] for m in MODELS],
        "logs": logs,
        "ideas": ideas,
        "validations": vals,
    }
    (WEB_DIR / "data.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    (WEB_DIR / "index.html").write_text(HTML_PAGE, encoding="utf-8")
    print(f"已生成网页数据: {WEB_DIR / 'data.json'}")


def main():
    print("=" * 50)
    print("智能体开始运行（GitHub Actions）")
    print(f"模型: {[m['name'] for m in MODELS]}")
    print("⚠️ 仅供研究，禁止直接上实盘")
    print("=" * 50)
    for sym in SYMBOLS:
        try:
            scan_symbol(sym)
        except Exception as e:
            print(f"[{sym}] 扫描异常: {e}")
    export_web_data()


if __name__ == "__main__":
    main()
