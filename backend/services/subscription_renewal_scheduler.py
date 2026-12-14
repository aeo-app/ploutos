"""
services/subscription_renewal_scheduler.py — automatic subscription renewal
================================================================================
Called periodically by main.py's APScheduler job (same pattern as
services/social_publish/scheduler.py). This is the actual mechanism that
makes billing recurring instead of one-time: finds every user whose paid
access is due to expire (or already has), who has NOT cancelled
(auto_renew=True — see db.payments_dynamo.cancel_auto_renew) and has a
verified saved payment method, and charges them automatically with no
shopper present — an Airwallex merchant-initiated transaction (MIT).

Pricing for the renewal charge comes from get_plan_price(plan_id,
currency) — the SAME Airwallex Product Catalog lookup used for the
original checkout (see services/airwallex_service.py) — using the
CURRENCY THE USER ORIGINALLY PAID IN, not a global default. A renewal
charged in a different currency than the original purchase would be a
real, visible discrepancy for the customer.

A failed renewal charge does NOT immediately revoke access — paid_until
keeps counting down on its own, and this job simply retries on every
subsequent run until it either succeeds or paid_until actually passes (at
which point is_user_paid() naturally starts returning False on its own,
same as it always has for anyone who never renews at all). This avoids
yanking access over a single transient card decline.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone

from db import (list_user_payments, get_user_entitlement, claim_activation, release_activation, list_users_due_for_renewal, save_payment_intent, set_payment_details, set_renewal_status, set_user_paid,
                update_payment_intent_status)
from db.dynamo import _pk
from services.airwallex_service import get_payment_intent as awx_get_payment_intent
from services import payment_outcome
from services.airwallex_service import (
    AirwallexError,
    PAID_ACCESS_DAYS,
    RENEWAL_GRACE_DAYS,
    RENEWAL_PENDING_HOLD_HOURS,
    RENEWAL_RETRY_HOURS,
    RENEWAL_WINDOW_HOURS,
    paid_access_delta,
    PAYMENT_CURRENCY,
    PLANS,
    confirm_renewal_with_consent,
    create_payment_intent,
    get_plan_price,
    get_plan,
)

logger = logging.getLogger(__name__)

RENEWAL_SUCCESS_STATUSES = {"SUCCEEDED"}


def _compute_next_paid_until(plan_id: str | None = None, current_paid_until: str | None = None, billing: str | None = None) -> str:
    """The new end of access after a renewal. Counted from the END of the period just paid for (not from "now"):
    the job charges up to RENEWAL_WINDOW_HOURS early, and counting from now would give away that time on every cycle
    and make the renewal date creep earlier each month."""
    base = datetime.now(timezone.utc)
    current = _parse(current_paid_until)
    if current is not None:
        if current.tzinfo is None:
            current = current.replace(tzinfo=timezone.utc)
        base = max(base, current)
    return (base + (paid_access_delta(plan_id, billing) or timedelta(days=PAID_ACCESS_DAYS))).isoformat().replace("+00:00", "Z")


def _set_status(intent_id: str, status: str) -> None:
    """Update the stored status of a payment just saved. Payments are looked up through a secondary index that can lag
    a moment behind a fresh write, so retry briefly rather than silently leaving the old status."""
    for attempt in range(5):
        if update_payment_intent_status(intent_id, status):
            return
        time.sleep(0.4 * (attempt + 1))
    logger.warning(f"[renewal] could not update the stored status of {intent_id} to {status}")


def _parse(ts):
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def _should_skip(entitlement: dict) -> str | None:
    """Why this user must NOT be charged on this run (None = go ahead). Stops the hourly job from
    charging twice for one period, hammering a declined card, or chasing someone forever."""
    now = datetime.now(timezone.utc)
    paid_until = _parse(entitlement.get("paid_until"))
    # Short plans (a day) renew only once the period has ended; monthly plans start RENEWAL_WINDOW_HOURS early.
    delta = paid_access_delta(entitlement.get("plan"), entitlement.get("billing"))
    window = 0.0 if (delta is not None and delta < timedelta(days=2)) else RENEWAL_WINDOW_HOURS
    if paid_until and paid_until - now > timedelta(hours=window):
        return "not due yet"
    if paid_until and now - paid_until > timedelta(days=RENEWAL_GRACE_DAYS):
        return f"access ended more than {RENEWAL_GRACE_DAYS:g} days ago — giving up"
    last = _parse(entitlement.get("last_renewal_attempt_at"))
    status = entitlement.get("renewal_status")
    if last and status == "pending" and now - last < timedelta(hours=RENEWAL_PENDING_HOLD_HOURS):
        return "a renewal charge is still pending"
    if last and status == "failed" and now - last < timedelta(hours=RENEWAL_RETRY_HOURS):
        return "last attempt failed recently — waiting before retrying"
    return None


def _grant_renewal(user_id: str, plan_id: str, currency: str, entitlement: dict, pk: str, sk: str, intent_id: str = "", billing: str | None = None) -> None:
    """Extend access for a renewal payment that has been paid — exactly once, however many of (this job, the webhook)
    notice it. Counted from the end of the period already paid for."""
    if not claim_activation(pk, sk):
        return
    try:
        current = get_user_entitlement(user_id).get("paid_until") or entitlement.get("paid_until")
        set_user_paid(user_id=user_id, is_paid=True, paid_until=_compute_next_paid_until(plan_id, current, billing or entitlement.get("billing")), plan=plan_id, currency=currency, billing=billing or entitlement.get("billing"))
    except Exception:
        release_activation(pk, sk)
        raise
    if intent_id:
        try:
            from services.email_service import notify_payment
            notify_payment(user_id=user_id, payment_intent_id=intent_id, kind="renewal")      # receipt + admin notice, once (claim above)
        except Exception as e:
            logger.error(f"[renewal] could not queue renewal e-mails for {intent_id}: {e}", exc_info=True)


def _reconcile_pending_renewal(user_id: str, entitlement: dict) -> str:
    """A renewal is recorded as 'pending' but nothing has settled it (its webhook has not come). Before this user can be
    charged again, ask Airwallex what happened to that payment and handle it first.
    Returns 'handled' (settled one way or the other — do not charge now), 'waiting' (still processing — do not charge),
    or 'none' (no earlier renewal payment found to check)."""
    last = next((p for p in list_user_payments(user_id, limit=10) if p.get("is_renewal")), None)
    if not last:
        return "none"
    intent_id = last["payment_intent_id"]
    try:
        live = awx_get_payment_intent(intent_id)
    except AirwallexError as e:
        logger.warning(f"[renewal] user={user_id} could not check pending renewal {intent_id}: {e} — not charging again")
        return "waiting"
    status = str(live.get("status", "")).upper()
    outcome = payment_outcome.outcome_of(live, RENEWAL_SUCCESS_STATUSES, {"FAILED", "CANCELLED", "EXPIRED"})
    plan_id = last.get("plan_id") or entitlement.get("plan") or "starter"
    currency = (last.get("currency") or entitlement.get("currency") or PAYMENT_CURRENCY).upper()
    _set_status(intent_id, status)
    if outcome == "succeeded":
        try:
            paid_ok = abs(float(live.get("amount")) - float(last.get("amount"))) < 0.005 if live.get("amount") is not None else True
        except (TypeError, ValueError):
            paid_ok = True
        if not paid_ok:
            logger.warning(f"[renewal] user={user_id} pending renewal {intent_id}: amount mismatch — not activating")
            return "waiting"
        _grant_renewal(user_id, plan_id, currency, entitlement, last["PK"], last["SK"], intent_id, last.get("billing"))
        set_renewal_status(user_id, "succeeded")
        logger.info(f"[renewal] user={user_id} pending renewal {intent_id} had succeeded — activated, no new charge")
        return "handled"
    if outcome == "failed" or status in ("REQUIRES_CUSTOMER_ACTION", "REQUIRES_PAYMENT_METHOD"):
        reason = payment_outcome.failure_reason(live) if outcome == "failed" else \
            "Your bank needs you to confirm this payment. Please pay again from the Billing page to renew."
        set_payment_details(intent_id, failure_reason=reason)
        set_renewal_status(user_id, "failed", reason=reason)     # retried later through the normal failed-retry wait
        logger.warning(f"[renewal] user={user_id} pending renewal {intent_id} ended as {status}: {reason}")
        return "handled"
    logger.info(f"[renewal] user={user_id} renewal {intent_id} is still {status} — not charging again")
    return "waiting"


def process_due_renewals() -> int:
    """Returns how many renewal attempts were made this run (successes
    and failures both count — this is a "how much work happened" metric
    for logging/monitoring, not a health signal on its own)."""
    due = list_users_due_for_renewal(within_hours=max(RENEWAL_WINDOW_HOURS, 24))
    if not due:
        return 0

    for entitlement in due:
        user_id = entitlement["user_id"]
        skip = _should_skip(entitlement)
        if str(entitlement.get("renewal_status") or "").lower() == "pending" and skip in (None, "a renewal charge is still pending"):
            # Never charge again on top of an unsettled renewal: find out what happened to it first.
            verdict = _reconcile_pending_renewal(user_id, entitlement)
            if verdict != "none":
                continue
            if skip:
                continue
        if skip:
            if skip != "not due yet":
                logger.info(f"[renewal] user={user_id} skipped: {skip}")
            continue
        plan_id = entitlement.get("plan") or "starter"
        customer_id = entitlement.get("airwallex_customer_id")
        consent_id = entitlement.get("payment_consent_id")
        currency = (entitlement.get("currency") or PAYMENT_CURRENCY).upper()

        if plan_id not in PLANS:
            logger.warning(f"[renewal] user={user_id} has unknown plan_id={plan_id!r}, skipping")
            continue

        logger.info(f"[renewal] processing due renewal for user={user_id} plan={plan_id} currency={currency}")
        try:
            # Price resolved from the SAME Airwallex Product Catalog
            # lookup the original checkout used, for the currency this
            # specific user actually paid in — not a hardcoded amount and
            # not a different currency than their original purchase.
            billing = entitlement.get("billing") or "monthly"
            amount = get_plan(plan_id, currency, billing=billing)["amount"]

            # Two-step, matching Airwallex's documented MIT flow exactly:
            # create an intent for the plan's price, then confirm it
            # against the saved, verified consent — this is the step that
            # actually charges the card with no shopper present.
            intent = create_payment_intent(user_id, plan_id, currency=currency, customer_id=customer_id, billing=billing, customer_present=False)
            # Recorded BEFORE the charge is confirmed, so a webhook that arrives while we are still waiting for
            # Airwallex's reply can already find this payment (it used to be ignored as "unknown").
            record_sk = save_payment_intent(
                user_id=user_id, payment_intent_id=intent["id"], amount=amount, currency=currency,
                status=intent.get("status", "CREATED"),
                description=f"{PLANS[plan_id]['name']} plan{' (yearly)' if billing == 'yearly' else ''} (auto-renewal)", plan_id=plan_id, is_renewal=True, billing=billing,
            )
            try:
                result = confirm_renewal_with_consent(intent["id"], customer_id, consent_id)
            except AirwallexError as e:
                _set_status(intent["id"], "FAILED")
                set_payment_details(intent["id"], failure_reason=e.readable)
                raise
            status = str(result.get("status", "")).upper()
            _set_status(intent["id"], status)
            outcome = payment_outcome.outcome_of(result, RENEWAL_SUCCESS_STATUSES, {"FAILED", "CANCELLED", "EXPIRED"})
            card = payment_outcome.card_of(result)
            if card:
                set_payment_details(intent["id"], card_brand=card.get("brand"), card_last4=card.get("last4"))

            if outcome == "succeeded":
                _grant_renewal(user_id, plan_id, currency, entitlement, _pk(user_id), record_sk, intent["id"])
                set_renewal_status(user_id, "succeeded")
                logger.info(f"[renewal] user={user_id} renewed successfully, plan={plan_id}, {amount} {currency}")
            elif outcome == "failed" or status in ("REQUIRES_CUSTOMER_ACTION", "REQUIRES_PAYMENT_METHOD"):
                # The bank wants the cardholder present (3-D Secure / OTP) or declined the card: nothing will settle by
                # itself, so say so now (the customer sees the reason on the Billing page) instead of leaving it "pending".
                reason = payment_outcome.failure_reason(result) if outcome == "failed" else \
                    "Your bank needs you to confirm this payment. Please pay again from the Billing page to renew."
                _set_status(intent["id"], "FAILED" if outcome == "failed" else status)
                set_payment_details(intent["id"], failure_reason=reason)
                set_renewal_status(user_id, "failed", reason=reason)
                logger.warning(f"[renewal] user={user_id} renewal not completed (status={status}): {reason}")
            else:
                # Not immediately a failure — some payment methods need an extra async step before settling. The
                # webhook (same payment_intent.* handling as any other intent) is the source of truth for those.
                set_renewal_status(user_id, "pending", reason=f"Payment status: {status}")
                logger.info(f"[renewal] user={user_id} renewal intent created, awaiting webhook confirmation (status={status})")

        except (AirwallexError, LookupError) as e:
            set_renewal_status(user_id, "failed", reason=getattr(e, "readable", str(e)))
            logger.error(f"[renewal] renewal charge failed for user={user_id}: {e}")
        except Exception as e:
            set_renewal_status(user_id, "failed", reason="Unexpected error — please contact support if this persists")
            logger.error(f"[renewal] unexpected error processing renewal for user={user_id}: {e}", exc_info=True)

    return len(due)
