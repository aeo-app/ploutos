"""
services/email_service.py — transactional email through fastapi-mail (SMTP)
================================================================
Four emails:

  1. Welcome / registration confirmation  -> the new user       (after they verify their email)
  2. New-registration notice              -> the admin(s)       (same moment)
  3. Payment confirmation / receipt        -> the paying user    (once a payment is CONFIRMED)
  4. Payment notice                        -> the admin(s)       (same moment: user, plan/pass, amount, currency, reference)

Rules this module keeps:
  * Email NEVER breaks the app. Every send is best-effort, runs in a background thread and only logs on failure.
  * Each event is sent once. Payments are claimed with a conditional write on the payment record, so the webhook,
    the status poll and the renewal job cannot send the same receipt twice.
  * Nothing is sent unless MAIL_FROM and MAIL_SERVER are set (so local/dev runs stay silent).

Sending goes through fastapi-mail (SMTP, pure Python). Use any SMTP account: your company mail, Zoho, Outlook /
Microsoft 365, Gmail (app password), Brevo, SendGrid / Mailgun SMTP, ... (the SMTP details come from the environment).

Configuration (environment):
  MAIL_FROM               sender address, e.g. no-reply@aeo-app.com                              (required to send)
  MAIL_FROM_NAME          display name, default "AEO-APP.ai"
  MAIL_SERVER             SMTP host, e.g. smtp.zoho.com                                            (required to send)
  MAIL_PORT               default 587
  MAIL_STARTTLS           default true  (port 587)
  MAIL_SSL_TLS            default false (set true with port 465)
  MAIL_USERNAME / MAIL_PASSWORD   SMTP login (omit both for an open relay)
  MAIL_VALIDATE_CERTS     default true
  MAIL_REPLY_TO           optional Reply-To address
  ADMIN_NOTIFY_EMAILS     comma-separated admin recipients; falls back to ADMIN_EMAILS
  APP_URL                 default https://aeo-app.com   (links in the emails)
  EMAIL_ENABLED           set to "false" to switch every email off
"""
from __future__ import annotations

import asyncio
import html
import logging
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor, Future
from datetime import datetime, timezone
from email.utils import parseaddr

logger = logging.getLogger(__name__)

BRAND = "AEO-APP.com"
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="email")
_pending: list[Future] = []
_pending_lock = threading.Lock()


# ── configuration ────────────────────────────────────────────────────────────

def _flag(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


def _from_email() -> str:
    """MAIL_FROM may be 'Name <a@b.com>' or just 'a@b.com' — only the address part is used here."""
    return parseaddr(os.getenv("MAIL_FROM", ""))[1].strip()


def _from_name() -> str:
    given = parseaddr(os.getenv("MAIL_FROM", ""))[0].strip()
    return os.getenv("MAIL_FROM_NAME", "").strip() or given or BRAND


def enabled() -> bool:
    return (os.getenv("EMAIL_ENABLED", "true").lower() != "false"
            and bool(_from_email()) and bool(os.getenv("MAIL_SERVER", "").strip()))


def _app_url() -> str:
    return os.getenv("APP_URL", "https://aeo-app.com").rstrip("/")


def admin_recipients() -> list[str]:
    raw = os.getenv("ADMIN_NOTIFY_EMAILS") or os.getenv("ADMIN_EMAILS", "")
    seen, out = set(), []
    for e in raw.split(","):
        e = e.strip()
        if e and e.lower() not in seen:
            seen.add(e.lower())
            out.append(e)
    return out


# ── sending ──────────────────────────────────────────────────────────────────

def _conn_config():
    from fastapi_mail import ConnectionConfig
    user = os.getenv("MAIL_USERNAME", "").strip()
    return ConnectionConfig(
        MAIL_USERNAME=user,
        MAIL_PASSWORD=os.getenv("MAIL_PASSWORD", ""),
        MAIL_FROM=_from_email(),
        MAIL_FROM_NAME=_from_name(),
        MAIL_SERVER=os.getenv("MAIL_SERVER", "").strip(),
        MAIL_PORT=int(os.getenv("MAIL_PORT", "587")),
        MAIL_STARTTLS=_flag("MAIL_STARTTLS", True),
        MAIL_SSL_TLS=_flag("MAIL_SSL_TLS", False),
        USE_CREDENTIALS=bool(user),
        VALIDATE_CERTS=_flag("MAIL_VALIDATE_CERTS", True),
        TIMEOUT=int(os.getenv("MAIL_TIMEOUT", "20")),
    )


def _send_now(to: list[str], subject: str, html_body: str, text_body: str) -> bool:
    """Send one email through fastapi-mail. Returns True when the SMTP server accepted it. Never raises."""
    to = [t for t in to if t]
    if not to or not enabled():
        return False
    try:
        from fastapi_mail import FastMail, MessageSchema, MessageType, MultipartSubtypeEnum
        msg = MessageSchema(
            subject=subject, recipients=to, body=html_body, subtype=MessageType.html,
            alternative_body=text_body, multipart_subtype=MultipartSubtypeEnum.alternative,
            reply_to=[os.getenv("MAIL_REPLY_TO").strip()] if os.getenv("MAIL_REPLY_TO") else [],
        )
        # This runs in a background worker thread (see _dispatch), so it owns its own event loop.
        asyncio.run(FastMail(_conn_config()).send_message(msg))
        logger.info("[email] sent '%s' to %s", subject, ", ".join(to))
        return True
    except Exception as e:  # never let email break the caller
        logger.error("[email] SMTP send failed for '%s' to %s: %s", subject, ", ".join(to), e)
    return False


def _dispatch(fn, *args) -> None:
    """Run a send in the background so signup / payment responses are never delayed by the mail server."""
    def _run():
        try:
            fn(*args)
        except Exception as e:
            logger.error("[email] background send failed: %s", e, exc_info=True)

    fut = _pool.submit(_run)
    with _pending_lock:
        _pending[:] = [f for f in _pending if not f.done()]
        _pending.append(fut)


def flush(timeout: float = 15.0) -> None:
    """Wait for queued emails (used by tests and on shutdown)."""
    with _pending_lock:
        futs = list(_pending)
    for f in futs:
        try:
            f.result(timeout=timeout)
        except Exception:
            pass


# ── layout ───────────────────────────────────────────────────────────────────

def _e(v) -> str:
    return html.escape(str(v if v is not None else "—"))


def _layout(title: str, intro_html: str, rows: list[tuple[str, str]] | None = None, cta: tuple[str, str] | None = None,
            footer_html: str = "") -> str:
    row_html = ""
    if rows:
        row_html = "<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='margin:18px 0;border-collapse:collapse'>" + "".join(
            f"<tr><td style='padding:9px 0;border-bottom:1px solid #e5e7eb;color:#64748b;font-size:14px;width:42%'>{_e(k)}</td>"
            f"<td style='padding:9px 0;border-bottom:1px solid #e5e7eb;color:#0f172a;font-size:14px;font-weight:600;text-align:right;word-break:break-all'>{v}</td></tr>"
            for k, v in rows) + "</table>"
    cta_html = ""
    if cta:
        cta_html = (f"<p style='margin:22px 0'><a href='{html.escape(cta[1], quote=True)}' style='background:#2563eb;color:#ffffff;text-decoration:none;"
                    f"padding:12px 22px;border-radius:8px;font-weight:600;font-size:14px;display:inline-block'>{_e(cta[0])}</a></p>")
    return (
        "<!doctype html><html><body style='margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif'>"
        "<table role='presentation' width='100%' cellpadding='0' cellspacing='0'><tr><td align='center' style='padding:28px 12px'>"
        "<table role='presentation' width='560' cellpadding='0' cellspacing='0' style='max-width:560px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden'>"
        f"<tr><td style='background:#0f172a;color:#ffffff;padding:18px 26px;font-size:18px;font-weight:700'>{BRAND}</td></tr>"
        f"<tr><td style='padding:26px'><h1 style='margin:0 0 12px;font-size:20px;color:#0f172a'>{_e(title)}</h1>"
        f"<div style='font-size:14.5px;line-height:1.6;color:#334155'>{intro_html}</div>{row_html}{cta_html}{footer_html}</td></tr>"
        f"<tr><td style='padding:14px 26px;background:#f8fafc;color:#94a3b8;font-size:12px'>You received this email because of activity on your {BRAND} account.</td></tr>"
        "</table></td></tr></table></body></html>"
    )


def _text(title: str, lines: list[str], rows: list[tuple[str, str]] | None = None, link: str | None = None) -> str:
    out = [title, ""] + lines
    if rows:
        out += [""] + [f"{k}: {v}" for k, v in rows]
    if link:
        out += ["", link]
    out += ["", f"— {BRAND}"]
    return "\n".join(out)


def _fmt_dt(iso: str | None) -> str:
    if not iso:
        return "—"
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%d %b %Y, %H:%M UTC")
    except (ValueError, TypeError):
        return str(iso)


def _money(amount, currency) -> str:
    try:
        return f"{float(amount):,.2f} {currency}"
    except (TypeError, ValueError):
        return f"{amount} {currency}"


# ── 1 + 2: signup ────────────────────────────────────────────────────────────

def send_welcome_email(*, email: str, full_name: str | None, company_name: str | None = None) -> bool:
    name = (full_name or "").strip() or "there"
    title = f"Welcome to {BRAND}, {name}!"
    intro = (f"<p>Your email is verified and your account is ready.</p>"
             f"<p>{_e(company_name) + ' is' if company_name else 'You are'} all set to track how AI answer engines recommend your brand, "
             f"get an SEO strategy and generate content.</p>")
    link = _app_url()
    return _send_now(
        [email], f"Welcome to {BRAND} — your account is ready",
        _layout(title, intro, cta=("Open your dashboard", link)),
        _text(title, ["Your email is verified and your account is ready.", "Sign in to open your dashboard:"], link=link),
    )


def send_admin_new_user_email(*, email: str, full_name: str | None, company_name: str | None, domain: str | None,
                              country: str | None = None, user_id: str | None = None, signed_up_at: str | None = None) -> bool:
    rows = [("Name", _e(full_name)), ("Email", _e(email)), ("Company", _e(company_name)), ("Domain", _e(domain)),
            ("Country", _e(country)), ("User ID", _e(user_id)), ("Registered", _e(_fmt_dt(signed_up_at or datetime.now(timezone.utc).isoformat())))]
    title = "New user registered"
    plain_rows = [(k, html.unescape(v)) for k, v in rows]
    return _send_now(
        admin_recipients(), f"[{BRAND}] New user: {email}",
        _layout(title, "<p>A new user has registered and verified their email.</p>", rows),
        _text(title, ["A new user has registered and verified their email."], plain_rows),
    )


# ── 3 + 4: payments ──────────────────────────────────────────────────────────

def send_payment_confirmation_email(*, p: dict) -> bool:
    """`p` keys: email, full_name, plan_name, amount, currency, reference, paid_at, access_until, auto_renew, card, is_renewal, is_pass"""
    name = (p.get("full_name") or "").strip() or "there"
    renewal = p.get("is_renewal")
    title = "Payment received — thank you!" if not renewal else "Your subscription was renewed"
    rows = [("Plan" if not p.get("is_pass") else "Pass", _e(p.get("plan_name"))),
            ("Amount paid", _e(_money(p.get("amount"), p.get("currency")))),
            ("Paid on", _e(_fmt_dt(p.get("paid_at")))),
            ("Type", _e("Automatic renewal" if renewal else "Checkout payment"))]
    if p.get("card"):
        rows.append(("Card", _e(p["card"])))
    if p.get("access_until"):
        rows.append(("Access until", _e(_fmt_dt(p["access_until"]))))
    if not p.get("is_pass"):
        rows.append(("Automatic renewal", _e("On — your saved card is charged every 30 days; cancel any time in Billing" if p.get("auto_renew") else "Not active yet — it switches on when your bank confirms the saved card")))
    rows.append(("Payment reference", _e(p.get("reference"))))
    intro = f"<p>Hi {_e(name)},</p><p>We have received your payment and your {'pass' if p.get('is_pass') else 'plan'} is active. Here is your receipt:</p>"
    plain_rows = [(k, html.unescape(v)) for k, v in rows]
    link = f"{_app_url()}/billing"
    return _send_now(
        [p.get("email")], f"Payment received — {p.get('plan_name')} ({_money(p.get('amount'), p.get('currency'))})",
        _layout(title, intro, rows, cta=("View billing", link)),
        _text(title, [f"Hi {name},", "", "We have received your payment and it is active. Your receipt:"], plain_rows, link),
    )


def send_admin_payment_email(*, p: dict) -> bool:
    rows = [("User", _e(p.get("full_name"))), ("Email", _e(p.get("email"))), ("Company", _e(p.get("company_name"))),
            ("User ID", _e(p.get("user_id"))), ("Plan / pass", _e(p.get("plan_name"))),
            ("Amount", _e(p.get("amount"))), ("Currency", _e(p.get("currency"))),
            ("Type", _e("Automatic renewal" if p.get("is_renewal") else "Checkout payment")),
            ("Paid on", _e(_fmt_dt(p.get("paid_at")))), ("Transaction reference", _e(p.get("reference")))]
    title = "Payment received"
    plain_rows = [(k, html.unescape(v)) for k, v in rows]
    return _send_now(
        admin_recipients(), f"[{BRAND}] Payment: {_money(p.get('amount'), p.get('currency'))} — {p.get('plan_name')} — {p.get('email') or p.get('user_id')}",
        _layout(title, "<p>A payment was confirmed by Airwallex.</p>", rows),
        _text(title, ["A payment was confirmed by Airwallex."], plain_rows),
    )


# ── public entry points (background, never raise) ─────────────────────────────

def notify_new_user(*, email: str, full_name: str | None, company_name: str | None, domain: str | None,
                    country: str | None = None, user_id: str | None = None) -> None:
    if not enabled():
        return
    _dispatch(lambda: send_welcome_email(email=email, full_name=full_name, company_name=company_name))
    _dispatch(lambda: send_admin_new_user_email(email=email, full_name=full_name, company_name=company_name,
                                                domain=domain, country=country, user_id=user_id))


def notify_payment(p: dict) -> None:
    if not enabled():
        return
    _dispatch(lambda: send_payment_confirmation_email(p=p))
    _dispatch(lambda: send_admin_payment_email(p=p))

