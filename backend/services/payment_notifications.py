"""
services/payment_notifications.py — the emails sent when a payment is CONFIRMED
==================================================================================
Called from every place that switches a plan / pass on (webhook, status poll, renewal job). Safe to call more than
once for the same payment: the first call claims the payment record and sends; later calls do nothing.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from core import starter_pass
from db import get_user_entitlement
from db.dynamo import get_registered_user
from db.payments_dynamo import claim_payment_emails, get_payment_intent
from services import email_service
from services.airwallex_service import PLANS

logger = logging.getLogger(__name__)


def notify_payment_success(record: dict | None) -> None:
    """Send the user's receipt and the admin's notification for a confirmed payment. Never raises."""
    try:
        if not record or not email_service.enabled():
            return
        pid = record.get("payment_intent_id")
        if not pid or not claim_payment_emails(pid):
            return
        fresh = get_payment_intent(pid) or record      # picks up activated_at / card details written just before
        user_id = fresh.get("user_id")
        user = get_registered_user(user_id) or {}
        is_pass = fresh.get("plan_id") == starter_pass.PASS_PLAN_ID
        plan_name = starter_pass.PASS_NAME if is_pass else (PLANS.get(fresh.get("plan_id"), {}).get("name") or fresh.get("description") or fresh.get("plan_id"))
        ent = {} if is_pass else (get_user_entitlement(user_id) or {})
        card = f"{fresh.get('card_brand') or 'Card'} •••• {fresh['card_last4']}" if fresh.get("card_last4") else None
        email_service.notify_payment({
            "user_id": user_id,
            "email": user.get("email"),
            "full_name": user.get("full_name"),
            "company_name": user.get("company_name"),
            "plan_name": plan_name,
            "amount": fresh.get("amount"),
            "currency": fresh.get("currency"),
            "reference": pid,
            "paid_at": fresh.get("activated_at") or datetime.now(timezone.utc).isoformat(),
            "access_until": ent.get("paid_until"),
            "auto_renew": bool(ent.get("auto_renew", False)),
            "card": card,
            "is_renewal": bool(fresh.get("is_renewal", False)),
            "is_pass": is_pass,
        })
    except Exception as e:
        logger.error("[email] payment notification failed: %s", e, exc_info=True)
