"""
trade_journal.py — Daily P&L, Trade Logs, Entry Marks & EOD GitHub Sync.

Stores persistent daily trading logs in `journal/YYYY-MM-DD.json` and
`journal/YYYY-MM-DD.md`, including:
  - Per-account and combined P&L, win rate, and executed orders/trades
  - Entry marks & Guardian exit triggers (Trailing SL, MTM SL, Manual)
  - Automated "What Was Done" review and "What To Do Next" action items
  - Optional user notes and GitHub `journal/` auto-commit/push at EOD
"""

from __future__ import annotations

import datetime
import json
import os
import subprocess
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
JOURNAL_DIR = os.path.join(BASE_DIR, "journal")


def _ensure_journal_dir() -> str:
    os.makedirs(JOURNAL_DIR, exist_ok=True)
    return JOURNAL_DIR


def _pair_orders_to_trades(orders: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Pairs completed BUY/SELL orders chronologically per tradingsymbol into round-trip trades."""
    completed = [o for o in (orders or []) if str(o.get("status") or "").upper() == "COMPLETE"]
    completed.sort(key=lambda o: str(o.get("order_timestamp") or ""))

    open_lots: Dict[str, List[Dict[str, Any]]] = {}
    trades: List[Dict[str, Any]] = []

    for o in completed:
        sym = str(o.get("tradingsymbol") or "")
        qty = int(o.get("quantity") or 0)
        px = float(o.get("average_price") or 0.0)
        side = str(o.get("transaction_type") or "").upper()
        ts = str(o.get("order_timestamp") or "")
        otype = str(o.get("order_type") or "")
        if not sym or qty <= 0:
            continue

        q_list = open_lots.setdefault(sym, [])
        signed_q = qty if side == "BUY" else -qty

        while signed_q != 0 and q_list and (q_list[0]["signed_q"] * signed_q < 0):
            head = q_list[0]
            matched = min(abs(head["signed_q"]), abs(signed_q))
            is_long = head["signed_q"] > 0
            entry_px = head["price"]
            exit_px = px
            pnl = (exit_px - entry_px) * matched if is_long else (entry_px - exit_px) * matched
            trades.append({
                "tradingsymbol": sym,
                "side": "LONG" if is_long else "SHORT",
                "qty": matched,
                "entry_time": head["ts"],
                "exit_time": ts,
                "entry_price": round(entry_px, 2),
                "exit_price": round(exit_px, 2),
                "pnl": round(pnl, 2),
                "order_type": otype,
            })
            if abs(head["signed_q"]) <= abs(signed_q):
                signed_q += head["signed_q"]
                q_list.pop(0)
            else:
                head["signed_q"] += signed_q
                signed_q = 0

        if signed_q != 0:
            q_list.append({"signed_q": signed_q, "price": px, "ts": ts})

    return trades


def _analyze_what_was_done(accounts_summary: List[Dict[str, Any]]) -> Tuple[List[str], List[str]]:
    """Generates factual 'What Was Done' and actionable 'What To Do Next' bullets."""
    done_notes: List[str] = []
    next_notes: List[str] = []

    all_trades = []
    all_events = []
    for a in accounts_summary:
        for t in a.get("trades", []):
            all_trades.append({**t, "account": a.get("user_name") or a.get("account_id")})
        for ev in a.get("events", []):
            all_events.append({**ev, "account": a.get("user_name") or a.get("account_id")})

    if not all_trades:
        done_notes.append("No closed round-trip trades recorded for this session.")
        next_notes.append("Wait for clean high-confluence setups before deploying capital.")
        return done_notes, next_notes

    wins = [t for t in all_trades if t["pnl"] > 0]
    losses = [t for t in all_trades if t["pnl"] < 0]
    best = max(all_trades, key=lambda t: t["pnl"])
    worst = min(all_trades, key=lambda t: t["pnl"])

    done_notes.append(f"Executed {len(all_trades)} closed trade(s): {len(wins)} win(s), {len(losses)} loss(es).")
    done_notes.append(f"Best trade: {best['tradingsymbol']} ({best['account']}) +₹{best['pnl']:,.2f} | Worst: {worst['tradingsymbol']} ({worst['account']}) ₹{worst['pnl']:,.2f}.")

    # Check pre-09:35 entries
    early_losses = [t for t in losses if " 09:1" in t.get("entry_time", "") or " 09:2" in t.get("entry_time", "") or " 09:30" in t.get("entry_time", "") or " 09:31" in t.get("entry_time", "") or " 09:32" in t.get("entry_time", "")]
    if early_losses:
        done_notes.append(f"Entered {len(early_losses)} losing trade(s) during opening volatility (before 09:35).")
        next_notes.append("Avoid full-lot entries before 09:35 AM; wait for opening range & spreads to settle.")

    # Check sub-50 option losses
    cheap_otm_losses = [t for t in losses if t["entry_price"] < 50.0]
    if cheap_otm_losses:
        done_notes.append(f"Took {len(cheap_otm_losses)} losing trade(s) in low-premium (<₹50) OTM options.")
        next_notes.append("Stick to ATM / near-ATM strikes (₹75–₹150) instead of sub-₹50 OTM options.")

    trail_hits = [e for e in all_events if e.get("type") == "TRAILING_SL_HIT"]
    mtm_hits = [e for e in all_events if e.get("type") == "MTM_SL_HIT"]
    if trail_hits:
        done_notes.append(f"Trailing SL protected profits {len(trail_hits)} time(s).")
    if mtm_hits:
        done_notes.append(f"MTM Stop Loss circuit breaker triggered {len(mtm_hits)} time(s).")
        next_notes.append("Keep Per-Pos SL tighter (10–15%) or reduce lot size so one bad leg doesn't trigger account-wide MTM SL.")

    if not next_notes:
        next_notes.append("Continue following Runner Target + Trailing SL discipline and stick to A+ setups.")

    return done_notes, next_notes


def build_daily_journal_entry(
    date_str: str,
    accounts_raw: List[Dict[str, Any]],
    user_notes: str = "",
) -> Dict[str, Any]:
    """Builds a structured daily journal entry from raw per-account Kite orders, positions & events."""
    accounts_summary: List[Dict[str, Any]] = []
    combined_pnl = 0.0
    total_trades = 0
    total_wins = 0

    for acc in accounts_raw:
        trades = _pair_orders_to_trades(acc.get("orders") or [])
        net_pos = acc.get("net_positions") or []
        kite_day_pnl = round(sum(float(p.get("pnl") or 0.0) for p in net_pos), 2) if net_pos else round(sum(t["pnl"] for t in trades), 2)
        wins = sum(1 for t in trades if t["pnl"] > 0)
        losses = sum(1 for t in trades if t["pnl"] < 0)
        win_rate = round((wins / len(trades) * 100.0), 1) if trades else 0.0

        combined_pnl += kite_day_pnl
        total_trades += len(trades)
        total_wins += wins

        accounts_summary.append({
            "account_id": acc.get("account_id", "primary"),
            "user_name": acc.get("user_name", acc.get("label", "Kite User")),
            "day_pnl": kite_day_pnl,
            "trade_count": len(trades),
            "wins": wins,
            "losses": losses,
            "win_rate": win_rate,
            "trades": trades,
            "events": list(acc.get("events") or [])[:15],
        })

    done_notes, next_notes = _analyze_what_was_done(accounts_summary)
    overall_wr = round((total_wins / total_trades * 100.0), 1) if total_trades else 0.0

    return {
        "date": date_str,
        "updated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "combined_pnl": round(combined_pnl, 2),
        "total_trades": total_trades,
        "overall_win_rate": overall_wr,
        "accounts": accounts_summary,
        "what_was_done": done_notes,
        "what_to_do": next_notes,
        "user_notes": user_notes or "",
    }


def _render_markdown(entry: Dict[str, Any]) -> str:
    lines = [
        f"# Daily Trading Journal — {entry['date']}",
        f"*Updated: {entry['updated_at']}*",
        "",
        f"## Summary",
        f"- **Combined Day P&L:** ₹{entry['combined_pnl']:+,.2f}",
        f"- **Total Closed Trades:** {entry['total_trades']} (Win Rate: {entry['overall_win_rate']}%)",
        "",
    ]
    for acc in entry.get("accounts", []):
        lines.append(f"### {acc['user_name']} (`{acc['account_id']}`) — ₹{acc['day_pnl']:+,.2f} ({acc['wins']}W / {acc['losses']}L)")
        if acc.get("trades"):
            lines.append("| Symbol | Side | Qty | Entry | Exit | P&L | Entry Time → Exit Time |")
            lines.append("|---|---|---:|---:|---:|---:|---|")
            for t in acc["trades"]:
                lines.append(
                    f"| {t['tradingsymbol']} | {t['side']} | {t['qty']} | ₹{t['entry_price']:.2f} | ₹{t['exit_price']:.2f} | ₹{t['pnl']:+,.2f} | {t['entry_time']} → {t['exit_time']} |"
                )
        else:
            lines.append("*No closed trades.*")
        lines.append("")

    lines.append("## What Was Done")
    for b in entry.get("what_was_done", []):
        lines.append(f"- {b}")
    lines.append("")
    lines.append("## What To Do Next")
    for b in entry.get("what_to_do", []):
        lines.append(f"- {b}")
    if entry.get("user_notes"):
        lines.append("")
        lines.append("## Personal Notes")
        lines.append(entry["user_notes"])
    lines.append("")
    return "\n".join(lines)


def save_daily_journal(entry: Dict[str, Any]) -> Tuple[str, str]:
    """Saves `journal/YYYY-MM-DD.json` and `journal/YYYY-MM-DD.md`."""
    _ensure_journal_dir()
    date_str = entry["date"]
    json_path = os.path.join(JOURNAL_DIR, f"{date_str}.json")
    md_path = os.path.join(JOURNAL_DIR, f"{date_str}.md")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(entry, f, indent=2, ensure_ascii=False)
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(_render_markdown(entry))
    return json_path, md_path


def load_daily_journal(date_str: str) -> Optional[Dict[str, Any]]:
    json_path = os.path.join(JOURNAL_DIR, f"{date_str}.json")
    if not os.path.exists(json_path):
        return None
    with open(json_path, "r", encoding="utf-8") as f:
        return json.load(f)


def list_journal_dates() -> List[Dict[str, Any]]:
    _ensure_journal_dir()
    items = []
    for fname in sorted(os.listdir(JOURNAL_DIR), reverse=True):
        if fname.endswith(".json"):
            date_str = fname[:-5]
            try:
                data = load_daily_journal(date_str) or {}
                items.append({
                    "date": date_str,
                    "combined_pnl": data.get("combined_pnl", 0.0),
                    "total_trades": data.get("total_trades", 0),
                    "updated_at": data.get("updated_at", ""),
                })
            except Exception:
                pass
    return items


def sync_journal_to_github(date_str: str, repo_dir: str = BASE_DIR) -> Dict[str, Any]:
    """Stages `journal/`, commits if changed, and pushes to `origin main`."""
    try:
        subprocess.run(["git", "add", "journal/"], cwd=repo_dir, check=True, capture_output=True, text=True)
        diff = subprocess.run(["git", "diff", "--cached", "--quiet", "--", "journal/"], cwd=repo_dir)
        if diff.returncode == 0:
            return {"ok": True, "committed": False, "message": "Journal already up to date in GitHub."}
        subprocess.run(
            ["git", "commit", "-m", f"journal: EOD P&L & trade log {date_str}"],
            cwd=repo_dir, check=True, capture_output=True, text=True,
        )
        subprocess.run(["git", "push", "origin", "main"], cwd=repo_dir, check=True, capture_output=True, text=True)
        return {"ok": True, "committed": True, "message": f"Journal {date_str} committed & pushed to GitHub."}
    except subprocess.CalledProcessError as exc:
        err = (exc.stderr or exc.stdout or str(exc)).strip()
        return {"ok": False, "error": err}
