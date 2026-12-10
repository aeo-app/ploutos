"""
Transactional e-mail (Mandrill by default, SendGrid optional; both over HTTPS): who gets told when a customer signs up and when a payment goes through.

  * signup   -> a welcome e-mail to the customer, and a "new customer" e-mail to the admins
  * payment  -> a receipt to the customer, and a "payment received" e-mail to the admins
               (first purchase, automatic renewal and the one-time Starter Pass)

Sending never blocks or breaks the request that triggered it: each notify_* call returns immediately, the mail is sent
from a background thread, and every failure is only logged. If no provider key is configured the mails are skipped (one
warning at startup), so the app keeps working on a machine without mail settings.

Settings (environment variables)
  MANDRILL_API_KEY     Mandrill (Mailchimp Transactional) API key — this is all you need; Mandrill is the default provider
  EMAIL_PROVIDER       "mandrill" (default) or "sendgrid"
  SENDGRID_API_KEY     only if EMAIL_PROVIDER=sendgrid
  MAIL_FROM            sender address — must be a verified sender / domain at the provider
  MAIL_FROM_NAME       sender name ("AEO-APP.com")
  MAIL_REPLY_TO        where replies go (a monitored inbox, e.g. support@…); the mails invite customers to reply
  ADMIN_NOTIFY_EMAILS  comma-separated admin recipients (falls back to ADMIN_EMAILS)
  FRONTEND_URL         used for the links inside the mails (default https://aeo-app.com)
  MAIL_ENABLED=false   switch all mail off;  MAIL_SUPPRESS_SEND=true  build the mails but do not send them
  MAIL_TIMEOUT         seconds to wait for the provider (default 20)
"""
from __future__ import annotations

import asyncio
import logging
import os
import threading
from datetime import datetime, timezone
from html import escape

logger = logging.getLogger(__name__)

_BRAND = "AEO-APP.com"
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


def _provider() -> str:
    p = (os.getenv("EMAIL_PROVIDER") or "mandrill").strip().lower()
    return p if p in ("sendgrid", "mandrill") else "mandrill"


def _api_key() -> str:
    return (os.getenv("MANDRILL_API_KEY") if _provider() == "mandrill" else os.getenv("SENDGRID_API_KEY") or "").strip()


def _sender() -> tuple[str, str]:
    return (os.getenv("MAIL_FROM") or "").strip(), (os.getenv("MAIL_FROM_NAME") or _BRAND).strip()


def _reply_to() -> str:
    """Where customers' replies go (the mails say "just reply to this email"). Defaults to the sender address."""
    return (os.getenv("MAIL_REPLY_TO") or "").strip()


def is_configured() -> bool:
    return _flag("MAIL_ENABLED", True) and bool(_api_key()) and bool(_sender()[0])


def log_startup_status() -> None:
    if not _flag("MAIL_ENABLED", True):
        logger.info("[mail] disabled (MAIL_ENABLED=false)")
    elif not is_configured():
        need = "MANDRILL_API_KEY" if _provider() == "mandrill" else "SENDGRID_API_KEY"
        logger.warning(f"[mail] {need} and MAIL_FROM are not set (EMAIL_PROVIDER={_provider()}) — signup and payment e-mails will NOT be sent")
    else:
        admins = admin_recipients()
        logger.info(f"[mail] ready: {_provider()} from {_sender()[0]}; admin recipients: {len(admins)}")
        if not admins:
            logger.warning("[mail] no admin recipients: set ADMIN_NOTIFY_EMAILS (or ADMIN_EMAILS) to receive the admin notifications")


# ── sending ──────────────────────────────────────────────────────────────────
class MailError(Exception):
    pass


def _strip_tags(html: str) -> str:
    import re
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"<[^>]+>", "", re.sub(r"</(p|tr|div|h\d)>|<br\s*/?>", "\n", html))).strip()


def _send_sendgrid(recipients: list[str], subject: str, html: str, text: str) -> None:
    import requests
    addr, name = _sender()
    body = {
        # one personalization per recipient, so the customer and the admins never see each other's address
        "personalizations": [{"to": [{"email": r}]} for r in recipients],
        "from": {"email": addr, "name": name},
        "subject": subject,
        "content": [{"type": "text/plain", "value": text}, {"type": "text/html", "value": html}],
    }
    if _reply_to():
        body["reply_to"] = {"email": _reply_to()}
    r = requests.post("https://api.sendgrid.com/v3/mail/send", json=body, timeout=int(os.getenv("MAIL_TIMEOUT", "20")),
                      headers={"Authorization": f"Bearer {_api_key()}"})
    if r.status_code not in (200, 201, 202):
        raise MailError(f"SendGrid {r.status_code}: {r.text[:300]}")


def _send_mandrill(recipients: list[str], subject: str, html: str, text: str) -> None:
    import requests
    addr, name = _sender()
    body = {"key": _api_key(), "message": {
        "html": html, "text": text, "subject": subject, "from_email": addr, "from_name": name,
        "to": [{"email": r, "type": "to"} for r in recipients], "preserve_recipients": False,
    }}
    if _reply_to():
        body["message"]["headers"] = {"Reply-To": _reply_to()}
    r = requests.post("https://mandrillapp.com/api/1.0/messages/send.json", json=body, timeout=int(os.getenv("MAIL_TIMEOUT", "20")))
    if r.status_code != 200:
        raise MailError(f"Mandrill {r.status_code}: {r.text[:300]}")
    bad = [f"{x.get('email')}: {x.get('status')} {x.get('reject_reason') or ''}".strip() for x in (r.json() or []) if x.get("status") in ("rejected", "invalid")]
    if bad:
        raise MailError("Mandrill rejected " + "; ".join(bad))


async def send_email(recipients: list[str], subject: str, html: str, text: str | None = None) -> bool:
    """Send one message through the configured provider. Returns True when the provider accepted it; never raises."""
    recipients = [r for r in recipients if r]
    if not recipients:
        return False
    if not is_configured():
        missing = [n for n, ok in ((("MANDRILL_API_KEY" if _provider() == "mandrill" else "SENDGRID_API_KEY"), bool(_api_key())), ("MAIL_FROM", bool(_sender()[0]))) if not ok]
        why = "MAIL_ENABLED=false" if not _flag("MAIL_ENABLED", True) else f"missing in the backend's environment: {', '.join(missing)} (EMAIL_PROVIDER={_provider()})"
        logger.warning(f"[mail] not configured ({why}) — skipped '{subject}' to {recipients}")
        return False
    if _flag("MAIL_SUPPRESS_SEND", False):
        logger.info(f"[mail] suppressed (MAIL_SUPPRESS_SEND) '{subject}' to {recipients}")
        return False
    try:
        send = _send_mandrill if _provider() == "mandrill" else _send_sendgrid
        await asyncio.to_thread(send, recipients, subject, html, text or _strip_tags(html))
        logger.info(f"[mail] sent '{subject}' to {recipients} via {_provider()}")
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


_BTN_ARROW = "&rarr;"
_FONT = "'Segoe UI',Roboto,Arial,Helvetica,sans-serif"
_CURRENCY_SYMBOL = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£", "SGD": "S$", "AUD": "A$", "CAD": "C$", "NZD": "NZ$", "JPY": "¥", "AED": "AED ", "HKD": "HK$"}


def _money(amount, currency) -> str:
    """4000 / 'INR' -> '₹4,000.00'. Falls back to '1.00 XYZ' for a currency without a known symbol."""
    cur = str(currency or "").upper()
    try:
        num = f"{float(amount):,.2f}"
    except (TypeError, ValueError):
        return f"{amount} {cur}".strip() or "—"
    sym = _CURRENCY_SYMBOL.get(cur)
    return f"{sym}{num}" if sym else f"{num} {cur}".strip()


def _brand_mark(size: int) -> str:
    return f'AEO-APP<span style="color:#c4b5fd">.com</span>'


def _fancy(*, hero_icon: str, icon_color: str, headline: str, sub: str, big: str = "", small: str = "", body: str, footer_note: str) -> str:
    """The branded e-mail used for the customer's welcome and receipt: purple banner with a round icon, white body, lavender footer.
    Table based with inline styles so Gmail, Outlook and Apple Mail all draw it the same way."""
    bigrow = (f'<tr><td align="center" style="padding:14px 24px 0;color:#ffffff;font-family:{_FONT};font-size:40px;font-weight:800;line-height:1.1">{big}</td></tr>' if big else "")
    smallrow = (f'<tr><td align="center" style="padding:6px 24px 0;color:#ddd6fe;font-family:{_FONT};font-size:14px">{small}</td></tr>' if small else "")
    return (
        '<!doctype html><html><body style="margin:0;padding:0;background:#f1effd">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1effd"><tr><td align="center" style="padding:24px 12px">'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #e4e0fb">'
        # banner
        f'<tr><td bgcolor="#5b2ff0" style="background-color:#5b2ff0;background-image:linear-gradient(135deg,#4b22e6 0%,#6d3bff 100%);border-radius:20px 20px 0 0">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">'
        f'<tr><td align="center" style="padding:26px 24px 0;color:#ffffff;font-family:{_FONT};font-size:28px;font-weight:800;letter-spacing:-.3px">{_brand_mark(28)}</td></tr>'
        f'<tr><td align="center" style="padding:20px 24px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td align="center" valign="middle" width="64" height="64" style="width:64px;height:64px;background:#ffffff;border-radius:32px;font-size:30px;line-height:64px;color:{icon_color};font-family:{_FONT};font-weight:800">{hero_icon}</td>'
        '</tr></table></td></tr>'
        f'<tr><td align="center" style="padding:18px 24px 0;color:#ffffff;font-family:{_FONT};font-size:30px;font-weight:800;line-height:1.2">{headline}</td></tr>'
        f'<tr><td align="center" style="padding:8px 24px 0;color:#ede9fe;font-family:{_FONT};font-size:16px;line-height:1.4">{sub}</td></tr>'
        f'{bigrow}{smallrow}<tr><td style="height:30px;line-height:30px;font-size:0">&nbsp;</td></tr>'
        '</table></td></tr>'
        # body
        f'<tr><td style="padding:30px 36px 8px;font-family:{_FONT};color:#1e1b4b;font-size:16px;line-height:1.65">{body}</td></tr>'
        f'<tr><td style="padding:0 36px"><div style="border-top:1px solid #e5e7f0;height:1px;line-height:1px;font-size:0">&nbsp;</div></td></tr>'
        f'<tr><td align="center" style="padding:22px 36px 26px;font-family:{_FONT};color:#1e1b4b;font-size:15px;line-height:1.6">Thanks for choosing {_BRAND}.<br><b style="color:#5b2ff0;font-size:16px">The {_BRAND} Team</b></td></tr>'
        # footer
        f'<tr><td align="center" bgcolor="#efecfc" style="background:#efecfc;padding:18px 24px;font-family:{_FONT};color:#4b5563;font-size:12.5px;line-height:1.6;border-radius:0 0 20px 20px">{footer_note}<br>&copy; {datetime.now(timezone.utc).year} {_BRAND}. All rights reserved.</td></tr>'
        '</table></td></tr></table></body></html>'
    )


def _cta(label: str, url: str) -> str:
    return (f'<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:26px auto 22px"><tr>'
            f'<td align="center" bgcolor="#4f27e8" style="background:#4f27e8;border-radius:999px"><a href="{escape(url, quote=True)}" style="display:inline-block;padding:15px 40px;font-family:{_FONT};font-size:17px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px">{escape(label)} {_BTN_ARROW}</a></td></tr></table>')


def _callout(icon: str, html: str, *, bg: str = "#fef3c7", bar: str = "#f59e0b", dot: str = "#f5b301") -> str:
    return (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0"><tr>'
            f'<td style="background:{bg};border-left:5px solid {bar};border-radius:10px;padding:14px 16px">'
            f'<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
            f'<td valign="top" width="34" style="padding-right:12px"><div style="width:30px;height:30px;border-radius:15px;background:{dot};color:#ffffff;text-align:center;line-height:30px;font-weight:800;font-size:17px;font-family:{_FONT}">{icon}</div></td>'
            f'<td valign="middle" style="font-family:{_FONT};font-size:14.5px;line-height:1.5;color:#1f2937">{html}</td></tr></table></td></tr></table>')


def welcome_email_html(first: str, app_url: str) -> str:
    body = (f'<p style="margin:0 0 14px;font-size:20px;font-weight:800">Hi {_e(first)},</p>'
            f'<p style="margin:0">Thank you for joining <b>{_BRAND}</b>. People now ask AI tools like ChatGPT, Gemini and Perplexity for answers and recommendations. '
            f'We\'re here to help your brand become part of those answers.</p>'
            + _cta("Get Started", app_url)
            + _callout("!", "<b>Didn\'t create this account?</b> Just reply to this email and our team will look into it.")
            + f'<p style="margin:6px 0 18px;text-align:center;font-size:15px">If you have a question, just reply to this email and our team will help.</p>')
    return _fancy(hero_icon="&#127881;", icon_color="#5b2ff0", headline=f"Welcome aboard, {_e(first)}!", sub=f"Your {_BRAND} account has been created successfully.",
                  body=body, footer_note=f"You received this email because you signed up for {_BRAND}.")


def receipt_email_html(*, first: str, kind: str, plan_name: str, amount: str, paid_on: str, card: str, until: str, renews: bool, payment_id: str, app_url: str) -> str:
    is_pass, is_renewal = kind == "pass", kind == "renewal"
    headline = "Your plan has been renewed" if is_renewal else "Your Starter Pass is active" if is_pass else "Payment received. Thank you!"
    sub = (f"Your {_e(plan_name)} plan has been renewed." if is_renewal else "Your one-time Starter Pass is ready to use." if is_pass else f"Your {_e(plan_name)} plan is now active.")
    intro = ("We\'ve renewed your <b>" + _e(plan_name) + "</b> plan, so your access carries on without a break. Here\'s your receipt for your records." if is_renewal
             else "Thanks for your payment. Your one-time Starter Pass is ready, and you can start using " + _BRAND + " right away. Here\'s your receipt for your records." if is_pass
             else "Thanks for your payment. Your <b>" + _e(plan_name) + "</b> plan is now active, and you can start using " + _BRAND + " right away. Here\'s your receipt for your records.")
    def row(label, value_html, last=False):
        bd = "" if last else "border-bottom:1px solid #e3e0f7;"
        return (f'<tr><td style="padding:12px 0;{bd}font-family:{_FONT};font-size:15px;color:#6b7280">{label}</td>'
                f'<td align="right" style="padding:12px 0;{bd}font-family:{_FONT};font-size:15px;font-weight:700;color:#1e1b4b">{value_html}</td></tr>')
    pill = ('<span style="display:inline-block;background:#d1fae5;color:#047857;border-radius:999px;padding:3px 14px;font-size:14px;font-weight:700">On</span>' if renews
            else '<span style="display:inline-block;background:#e5e7eb;color:#4b5563;border-radius:999px;padding:3px 14px;font-size:14px;font-weight:700">Off</span>')
    rows = [row("Plan", _e(plan_name)), row("Amount paid", _e(amount)), row("Date", _e(paid_on))]
    if card:
        rows.append(row("Payment method", _e(card)))
    if until and not is_pass:
        rows.append(row("Access until", _e(until)))
    if not is_pass:
        rows.append(row("Auto-renewal", pill))
    rows.append(row("Payment ID", f'<span style="font-family:Consolas,Menlo,monospace;font-size:13.5px;font-weight:600">{_e(payment_id)}</span>', last=True))
    box = ('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;background:#f5f3ff;border:1px solid #e0dcf7;border-radius:14px"><tr><td style="padding:6px 22px">'
           f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">{"".join(rows)}</table></td></tr></table>')
    note = _callout("!", "<b>About auto-renewal:</b> Your card will be charged automatically when this period ends, so your access continues without a break.You can cancel your subscription at any time.") if renews and not is_pass else ""
    body = (f'<p style="margin:0 0 12px;font-size:16px">Hi {_e(first)},</p><p style="margin:0">{intro}</p>' + box + note + _cta(f"Open {_BRAND}", app_url)
            + f'<p style="margin:0 0 16px;text-align:center;font-size:14.5px;color:#4b5563">Need to check your past payments? Go to the <b style="color:#5b2ff0">Billing page</b> inside the app.<br>If you have a question, just reply to this email and our team will help.</p>')
    return _fancy(hero_icon="&#10003;", icon_color="#16a34a", headline=headline, sub=sub, big=_e(amount), small=f"Paid on {_e(paid_on)}", body=body,
                  footer_note=f"You received this email because of a payment made on {_BRAND}.")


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
        customer_html = welcome_email_html(first, _app_url())
        customer_text = (f"Welcome aboard, {first}!\n\nYour {_BRAND} account has been created successfully.\n\nThank you for joining {_BRAND}. People now ask AI tools like ChatGPT, Gemini and Claude for answers and recommendations. We're here to help your brand become part of those answers.\n\nGet started: {_app_url()}\n\nDidn't create this account? Just reply to this email and our team will look into it.\n\nThe {_BRAND} Team\n")
        await send_email([email], f"Welcome to AEO-APP.com, {first}!", customer_html, customer_text)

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


def notify_team_invite(*, email: str, name: str, inviter: str, company_name: str) -> None:
    """A team member was added: tell them who invited them and exactly what to do to get in."""
    async def work():
        from urllib.parse import quote
        first = (name or "").strip().split(" ")[0] or "there"
        url = f"{_app_url()}/reset?invite={quote(email, safe='@')}"
        html = _layout(
            f"{_e(inviter)} invited you to {_BRAND}",
            f"Hi {escape(first)}, {_e(inviter)} added you to the {_e(company_name)} account on {_BRAND}, so you can work on its domains together. "
            f"You need to set a password before you can sign in. It takes about a minute:",
            [("Step 1", "Press the button below. It opens the page where you set your password."),
             ("Step 2", "Press “Send OTP”. We email a 6-digit code (OTP) to this address."),
             ("Step 3", "Enter the OTP, choose your own password and confirm it."),
             ("Step 4", f"Sign in with {_e(email)} and your new password."),
             ("Your sign-in email", _e(email))],
            button=("Set my password", url),
            footer=(f"The button not working? Copy this link into your browser: {_e(url)}<br>"
                    f"If you were not expecting this invitation, you can ignore this email and nothing will happen."),
        )
        text = (f"Hi {first},\n\n{inviter} added you to the {company_name} account on {_BRAND}. You need to set a password before you can sign in:\n\n"
                f"1. Open this link: {url}\n2. Press \"Send OTP\" - we email a 6-digit code (OTP) to {email}.\n"
                f"3. Enter the OTP, choose your own password and confirm it.\n4. Sign in with {email} and your new password.\n\n"
                f"If you were not expecting this invitation, you can ignore this email.\n")
        await send_email([email], f"{inviter} invited you to {_BRAND}: set your password", html, text)
    _fire(work, "team-invite")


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
            html = receipt_email_html(first=(name or "").strip().split(" ")[0] or "there", kind=kind, plan_name=plan_name, amount=_money(pay.get("amount"), pay.get("currency")),
                                      paid_on=_day(pay.get("created_at")), card=(f"{str(pay.get('card_brand') or '').title()} ending in {pay['card_last4']}" if pay.get("card_last4") else (ent.get("payment_method_summary") or "")),
                                      until=_day(until) if until else "", renews=renews, payment_id=payment_intent_id, app_url=_app_url())
            title = {"renewal": "Your plan has been renewed", "pass": "Your Starter Pass is active"}.get(kind, "Payment received. Thank you!")
            text = f"{title}\n\nPlan: {plan_name}\nAmount paid: {_money(pay.get('amount'), pay.get('currency'))}\nDate: {_day(pay.get('created_at'))}\nPayment ID: {payment_intent_id}\n\nIf you have a question, just reply to this email.\n"
            subject = (
                f"Payment received. Your {plan_name} plan is now active"
                if kind == "new"
                else f"Your {plan_name} plan has been renewed"
                if kind == "renewal"
                else "Your Starter Pass is active"
            )
            await send_email([email], subject, html, text)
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


# ── social media calendar + published posts ──────────────────────────────────
def _platform_names(platforms) -> str:
    try:
        from services.social_publish.publish_service import PLATFORM_LABELS
    except Exception:  # noqa: BLE001
        PLATFORM_LABELS = {}
    return ", ".join(PLATFORM_LABELS.get(p, str(p).replace("_", " ").title()) for p in platforms) or "—"


def _recipients_for(email: str) -> tuple[list[str], list[str]]:
    """(customer, admins): an admin who is also the customer gets the customer's mail only, not two copies."""
    customer = [email] if email and "@" in email else []
    mine = {e.lower() for e in customer}
    return customer, [a for a in admin_recipients() if a.lower() not in mine]


def notify_calendar_generated(*, user_id: str, cycle: int, keywords: list[str], posters: int, reels: int, channels: list[str],
                              company_name: str = "", domain: str = "") -> None:
    """A social media calendar was generated: tell the customer and the admins."""
    async def work():
        from db.dynamo import get_registered_user
        user = get_registered_user(user_id) or {}
        email, name = user.get("email", ""), user.get("full_name", "")
        first = (name or "").strip().split(" ")[0] or "there"
        month = f"Month {int(cycle) + 1}"
        chans = _platform_names(channels)
        kws = ", ".join(keywords[:10]) or "—"
        customer, admins = _recipients_for(email)
        if customer:
            weekly = f"{posters // 4} posters" + (f" + {reels // 4} reels" if reels else "") + " a week" if posters >= 4 else ""
            rows = [("Calendar", _e(month)), ("Posters", _e(posters)), ("Reels", _e(reels) if reels else "Not included in your plan"),
                    *([("Each week", _e(weekly))] if weekly else []), ("Channels", _e(chans)), ("Keywords", _e(kws))]
            html = _layout(f"Your social media calendar is ready, {first}!",
                           f"We have created your <b>{escape(month)}</b> social media calendar. Open it to review the posters{' and reels' if reels else ''}, edit the captions and schedule your posts.",
                           rows, button=("Open my calendar", f"{_app_url()}"),
                           footer="Reply to this email if you need anything changed.")
            await send_email(customer, f"Your {month} social media calendar is ready", html,
                             f"Your social media calendar is ready\n\n{month}\nPosters: {posters}\nReels: {reels}\nChannels: {chans}\nKeywords: {kws}\n\nOpen the app: {_app_url()}\n")
        else:
            logger.warning(f"[mail] calendar for user={user_id}: no e-mail address on file, customer notice skipped")
        if admins:
            rows = [("Customer", _e(name)), ("E-mail", _e(email)), ("Company", _e(company_name or user.get("company_name"))), ("Website", _e(domain or user.get("domain"))),
                    ("Calendar", _e(month)), ("Posters", _e(posters)), ("Reels", _e(reels)), ("Channels", _e(chans)), ("Keywords", _e(kws)), ("User ID", _e(user_id)), ("Created", _e(_when()))]
            html = _layout("Social media calendar generated", "A customer's social media calendar has just been generated.", rows)
            await send_email(admins, f"Calendar generated: {company_name or name or email or user_id} ({month})", html,
                             f"Social media calendar generated\n\nCustomer: {name} <{email}>\nCalendar: {month}\nPosters: {posters}\nReels: {reels}\nChannels: {chans}\nUser ID: {user_id}\n")
    _fire(work, "calendar")


def notify_post_published(*, user_id: str, platforms: list[str], caption: str = "", image_url: str = "", is_reel: bool = False, how: str = "now") -> None:
    """A post went live on at least one platform: tell the customer and the admins. `platforms` are only those that just succeeded."""
    if not platforms:
        return

    async def work():
        from db.dynamo import get_registered_user
        user = get_registered_user(user_id) or {}
        email, name = user.get("email", ""), user.get("full_name", "")
        first = (name or "").strip().split(" ")[0] or "there"
        what = "reel" if is_reel else "post"
        names = _platform_names(platforms)
        snippet = (caption or "").strip().replace("\n", " ")
        snippet = (snippet[:200] + "…") if len(snippet) > 200 else snippet
        when = _when()
        via = "at its scheduled time" if how == "scheduled" else "just now"
        customer, admins = _recipients_for(email)
        if customer:
            rows = [("Published on", _e(names)), ("Type", _e(what.title())), ("Published", _e(when))] + ([("Caption", _e(snippet))] if snippet else [])
            html = _layout(f"Your {what} is live, {first}!", f"Your {what} was published {via} on <b>{escape(names)}</b>.", rows,
                           button=("Open my calendar", _app_url()), footer="You received this email because a post was published from your account.")
            await send_email(customer, f"Your {names} {what} is now live", html,
                             f"Your {what} is live\n\nPublished on: {names}\nWhen: {when}\n" + (f"Caption: {snippet}\n" if snippet else ""))
        else:
            logger.warning(f"[mail] published post for user={user_id}: no e-mail address on file, customer notice skipped")
        if admins:
            rows = [("Customer", _e(name)), ("E-mail", _e(email)), ("Company", _e(user.get("company_name"))), ("Website", _e(user.get("domain"))),
                    ("Published on", _e(names)), ("Type", _e(what.title())), ("How", _e("Scheduled" if how == "scheduled" else "Posted now")), ("When", _e(when))]
            if snippet:
                rows.append(("Caption", _e(snippet)))
            rows.append(("User ID", _e(user_id)))
            html = _layout(f"A {what} was published", f"A customer's {what} went live on <b>{escape(names)}</b>.", rows)
            await send_email(admins, f"Post published: {name or email or user_id} on {names}", html,
                             f"A {what} was published\n\nCustomer: {name} <{email}>\nPlatforms: {names}\nWhen: {when}\nUser ID: {user_id}\n")
    _fire(work, "published")
