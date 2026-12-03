"""
Transactional e-mail (fastapi-mail): who gets told when a customer signs up and when a payment goes through.

  * signup   -> a welcome e-mail to the customer, and a "new customer" e-mail to the admins
  * payment  -> a receipt to the customer, and a "payment received" e-mail to the admins
               (first purchase, automatic renewal and the one-time Starter Pass)

Sending never blocks or breaks the request that triggered it: each notify_* call returns immediately, the mail is sent
from a background thread, and every failure is only logged. If SMTP is not configured the mails are skipped (one
warning at startup), so the app keeps working on a machine without mail settings.

Settings (environment variables)
  MAIL_SERVER, MAIL_PORT (587), MAIL_USERNAME, MAIL_PASSWORD
  MAIL_FROM            sender address (defaults to MAIL_USERNAME)
  MAIL_FROM_NAME       sender name ("AEO-APP.ai")
  MAIL_STARTTLS (true) / MAIL_SSL_TLS (false)   — port 587 uses STARTTLS, port 465 uses SSL_TLS
  MAIL_USE_CREDENTIALS (true), MAIL_VALIDATE_CERTS (true)
  ADMIN_NOTIFY_EMAILS  comma-separated admin recipients (falls back to ADMIN_EMAILS)
  FRONTEND_URL         used for the links inside the mails (default https://aeo-app.com)
  MAIL_ENABLED=false   switch all mail off
"""
from __future__ import annotations

import asyncio
import logging
import os
import threading
from datetime import datetime, timezone
from html import escape

logger = logging.getLogger(__name__)

_BRAND = "AEO-APP.ai"
_ACCENT = "#612FFF"


def _flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    return default if raw is None or raw.strip() == "" else raw.strip().lower() in ("1", "true", "yes", "on")


def _emails(raw: str) -> list[str]:
    return [e.strip() for e in (raw or "").replace(";", ",").split(",") if e.strip() and "@" in e]


def admin_recipients() -> list[str]:
    seen, out = set(), []
    for e in _emails(os.getenv("ADMIN_NOTIFY_EMAILS", "")) or _emails(os.getenv("ADMIN_EMAILS", "")):
        if e.lower() not in seen:
            seen.add(e.lower())
            out.append(e)
    return out


def _app_url() -> str:
    return (os.getenv("FRONTEND_URL") or "https://aeo-app.com").rstrip("/")


def is_configured() -> bool:
    return _flag("MAIL_ENABLED", True) and bool(os.getenv("MAIL_SERVER")) and bool(os.getenv("MAIL_FROM") or os.getenv("MAIL_USERNAME"))


_mailer = None


def _get_mailer():
    """The fastapi-mail client, built once from the environment (None when mail is not configured)."""
    global _mailer
    if _mailer is not None:
        return _mailer
    if not is_configured():
        return None
    from fastapi_mail import ConnectionConfig, FastMail
    port = int(os.getenv("MAIL_PORT", "587"))
    ssl_tls = _flag("MAIL_SSL_TLS", port == 465)
    cfg = ConnectionConfig(
        MAIL_USERNAME=os.getenv("MAIL_USERNAME", ""),
        MAIL_PASSWORD=os.getenv("MAIL_PASSWORD", ""),
        MAIL_FROM=os.getenv("MAIL_FROM") or os.getenv("MAIL_USERNAME", ""),
        MAIL_FROM_NAME=os.getenv("MAIL_FROM_NAME", _BRAND),
        MAIL_SERVER=os.getenv("MAIL_SERVER", ""),
        MAIL_PORT=port,
        MAIL_STARTTLS=_flag("MAIL_STARTTLS", not ssl_tls),
        MAIL_SSL_TLS=ssl_tls,
        USE_CREDENTIALS=_flag("MAIL_USE_CREDENTIALS", bool(os.getenv("MAIL_USERNAME"))),
        VALIDATE_CERTS=_flag("MAIL_VALIDATE_CERTS", True),
        SUPPRESS_SEND=1 if _flag("MAIL_SUPPRESS_SEND", False) else 0,
        TIMEOUT=int(os.getenv("MAIL_TIMEOUT", "20")),
    )
    _mailer = FastMail(cfg)
    return _mailer


def log_startup_status() -> None:
    if not _flag("MAIL_ENABLED", True):
        logger.info("[mail] disabled (MAIL_ENABLED=false)")
    elif not is_configured():
        logger.warning("[mail] MAIL_SERVER / MAIL_USERNAME / MAIL_PASSWORD are not set — signup and payment e-mails will NOT be sent")
    else:
        admins = admin_recipients()
        logger.info(f"[mail] ready: {os.getenv('MAIL_SERVER')}:{os.getenv('MAIL_PORT', '587')} from {os.getenv('MAIL_FROM') or os.getenv('MAIL_USERNAME')}; admin recipients: {len(admins)}")
        if not admins:
            logger.warning("[mail] no admin recipients: set ADMIN_NOTIFY_EMAILS (or ADMIN_EMAILS) to receive the admin notifications")


# ── sending ──────────────────────────────────────────────────────────────────
async def send_email(recipients: list[str], subject: str, html: str, text: str | None = None) -> bool:
    """Send one message through fastapi-mail. Returns True when handed to the SMTP server; never raises."""
    recipients = [r for r in recipients if r]
    if not recipients:
        return False
    mailer = _get_mailer()
    if mailer is None:
        logger.info(f"[mail] not configured — skipped '{subject}' to {recipients}")
        return False
    try:
        from fastapi_mail import MessageSchema, MessageType
        msg = MessageSchema(subject=subject, recipients=recipients, body=html, subtype=MessageType.html,
                            alternative_body=text) if text else MessageSchema(subject=subject, recipients=recipients, body=html, subtype=MessageType.html)
        await mailer.send_message(msg)
        logger.info(f"[mail] sent '{subject}' to {recipients}")
        return True
    except Exception as e:  # noqa: BLE001 — a mail problem must never break signup or a payment
        logger.error(f"[mail] could not send '{subject}' to {recipients}: {e}")
        return False


def _fire(coro_factory, label: str) -> None:
    """Run the async work on its own thread (works from sync code, a scheduler thread or inside a request)."""
    def run():
        try:
            asyncio.run(coro_factory())
        except Exception as e:  # noqa: BLE001
            logger.error(f"[mail] {label} failed: {e}", exc_info=True)
    threading.Thread(target=run, name=f"mail-{label}", daemon=True).start()


# ── layout ───────────────────────────────────────────────────────────────────
def _e(v) -> str:
    return escape(str(v if v not in (None, "") else "—"))


def _layout(title: str, intro: str, rows: list[tuple[str, str]], button: tuple[str, str] | None = None, footer: str = "") -> str:
    table = "".join(
        f'<tr><td style="padding:8px 12px;color:#6b7280;font-size:14px;border-bottom:1px solid #eef0f3;white-space:nowrap">{escape(k)}</td>'
        f'<td style="padding:8px 12px;color:#111827;font-size:14px;border-bottom:1px solid #eef0f3;font-weight:600">{v}</td></tr>'
        for k, v in rows
    )
    btn = (f'<p style="margin:24px 0 8px"><a href="{escape(button[1], quote=True)}" style="background:{_ACCENT};color:#ffffff;text-decoration:none;'
           f'padding:11px 20px;border-radius:8px;font-size:14px;font-weight:600;display:inline-block">{escape(button[0])}</a></p>') if button else ""
    return (
        '<div style="background:#f5f6f8;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">'
        '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">'
        f'<div style="background:{_ACCENT};padding:18px 24px;color:#ffffff;font-size:18px;font-weight:700">{_BRAND}</div>'
        f'<div style="padding:24px"><h2 style="margin:0 0 10px;font-size:20px;color:#111827">{escape(title)}</h2>'
        f'<p style="margin:0 0 16px;color:#374151;font-size:14px;line-height:1.6">{intro}</p>'
        + (f'<table style="width:100%;border-collapse:collapse;margin:8px 0">{table}</table>' if rows else "")
        + btn
        + (f'<p style="margin:16px 0 0;color:#6b7280;font-size:12px;line-height:1.5">{footer}</p>' if footer else "")
        + '</div></div>'
        f'<p style="text-align:center;color:#9ca3af;font-size:12px;margin:14px 0 0">© {datetime.now(timezone.utc).year} {_BRAND}</p></div>'
    )


def _when(iso: str | None = None) -> str:
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00")) if iso else datetime.now(timezone.utc)
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
    except ValueError:
        d = datetime.now(timezone.utc)
    return d.astimezone(timezone.utc).strftime("%d %b %Y, %H:%M UTC")


def _day(iso: str | None) -> str:
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        return d.strftime("%d %b %Y")
    except (TypeError, ValueError):
        return "—"


# ── signup ───────────────────────────────────────────────────────────────────
def notify_signup(*, user_id: str, email: str, full_name: str, company_name: str, domain: str, country: str = "") -> None:
    """New customer signed up: welcome mail to them + notification to the admins."""
    async def work():
        first = (full_name or "").strip().split(" ")[0] or "there"
        verify_hint = "We've also sent a 6-digit verification code to this address. Enter it on the sign-up screen to activate your account."
        customer_html = _layout(
            f"Welcome to {_BRAND}, {first}!",
            f"Thanks for creating your account for <b>{_e(company_name)}</b>. {verify_hint}<br><br>"
            f"Once you're in, you can run your AI-visibility analysis for <b>{_e(domain)}</b>, plan your content calendar and publish to your social accounts.",
            [("Account e-mail", _e(email)), ("Company", _e(company_name)), ("Website", _e(domain))],
            ("Open " + _BRAND, _app_url()),
            "If you didn't create this account, you can ignore this e-mail.",
        )
        customer_text = (f"Welcome to {_BRAND}, {first}!\n\nThanks for creating your account for {company_name}. {verify_hint}\n\n{_app_url()}\n")
        await send_email([email], f"Welcome to {_BRAND}", customer_html, customer_text)

        admins = admin_recipients()
        if admins:
            admin_html = _layout(
                "New customer signed up",
                "A new customer has just created an account.",
                [("Name", _e(full_name)), ("E-mail", _e(email)), ("Company", _e(company_name)), ("Website", _e(domain)),
                 ("Country", _e(country)), ("User ID", _e(user_id)), ("Signed up", _e(_when()))],
            )
            await send_email(admins, f"New signup: {company_name or email}", admin_html,
                             f"New customer signed up\n\nName: {full_name}\nE-mail: {email}\nCompany: {company_name}\nWebsite: {domain}\nCountry: {country}\nUser ID: {user_id}\n")
    _fire(work, "signup")


# ── payment ──────────────────────────────────────────────────────────────────
_KIND_LABEL = {"new": "New subscription", "renewal": "Automatic renewal", "pass": "Starter Pass (one-time)"}


def notify_payment(*, user_id: str, payment_intent_id: str, kind: str = "new") -> None:
    """A payment has gone through and access was granted: receipt to the customer + notification to the admins.
    kind: 'new' (first purchase / plan change), 'renewal' (automatic charge) or 'pass' (one-time Starter Pass).
    The details are read from the database on the mail thread, so the caller is never slowed down."""
    async def work():
        from db.dynamo import get_registered_user
        from db.payments_dynamo import get_payment_intent, get_user_entitlement
        from services.airwallex_service import PLANS
        user = get_registered_user(user_id) or {}
        pay = get_payment_intent(payment_intent_id) or {}
        ent = get_user_entitlement(user_id) or {}
        plan_id = pay.get("plan_id") or ent.get("plan") or ""
        plan_name = "Starter Pass" if plan_id == "starter_pass" else (PLANS.get(plan_id, {}).get("name") or plan_id or "Plan")
        amount = f"{pay.get('amount', '')} {str(pay.get('currency', '')).upper()}".strip() or "—"
        card = f"{str(pay.get('card_brand') or '').title()} •••• {pay['card_last4']}".strip() if pay.get("card_last4") else (ent.get("payment_method_summary") or "")
        email, name = user.get("email", ""), user.get("full_name", "")
        is_pass = kind == "pass"
        until = None if is_pass else ent.get("paid_until")
        renews = (not is_pass) and bool(ent.get("auto_renew")) and bool(ent.get("payment_consent_id"))
        paid_at = _when(pay.get("created_at"))

        rows = [("Plan", _e(plan_name)), ("Amount paid", _e(amount)), ("Date", _e(paid_at))]
        if card:
            rows.append(("Payment method", _e(card)))
        if until:
            rows.append(("Access until", _e(_day(until))))
        if not is_pass:
            rows.append(("Auto-renewal", "On — your card is charged automatically at the end of each period" if renews else "Off"))
        rows.append(("Payment ID", _e(payment_intent_id)))

        if email:
            title = {"renewal": "Your plan has been renewed", "pass": "Your Starter Pass is active"}.get(kind, "Payment received — thank you!")
            intro = (f"Hi {_e((name or '').split(' ')[0] or 'there')}, " + {
                "renewal": f"we've renewed your <b>{_e(plan_name)}</b> plan. Here is your receipt.",
                "pass": "your one-time Starter Pass payment went through and it's ready to use. Here is your receipt.",
            }.get(kind, f"your payment for the <b>{_e(plan_name)}</b> plan went through and your plan is now active. Here is your receipt."))
            html = _layout(title, intro, rows, ("Open " + _BRAND, _app_url()),
                           "You can see your payments and turn automatic renewal on or off any time on the Billing page." if not is_pass else "")
            text = f"{title}\n\nPlan: {plan_name}\nAmount: {amount}\nDate: {paid_at}\nPayment ID: {payment_intent_id}\n"
            await send_email([email], f"{_BRAND} receipt — {plan_name}", html, text)
        else:
            logger.warning(f"[mail] payment {payment_intent_id}: no e-mail address on file for user={user_id}, customer receipt skipped")

        admins = admin_recipients()
        if admins:
            admin_rows = [("Type", _e(_KIND_LABEL.get(kind, kind))), ("Customer", _e(name)), ("E-mail", _e(email)),
                          ("Company", _e(user.get("company_name"))), ("Website", _e(user.get("domain")))] + rows + [("User ID", _e(user_id))]
            html = _layout("Payment received", f"A payment of <b>{_e(amount)}</b> was received for the <b>{_e(plan_name)}</b> plan.", admin_rows)
            await send_email(admins, f"Payment received: {amount} — {name or email or user_id} ({plan_name})", html,
                             f"Payment received\n\nType: {_KIND_LABEL.get(kind, kind)}\nCustomer: {name} <{email}>\nPlan: {plan_name}\nAmount: {amount}\nPayment ID: {payment_intent_id}\n")
    _fire(work, "payment")
