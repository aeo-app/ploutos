"""
db/payments_dynamo.py — Payment & entitlement data, in its own DynamoDB table
==================================================================================
Payment transaction records (Airwallex PaymentIntents) and entitlements
(is_paid / plan / paid_until per user) used to live in the same single table
as SEO analyses, sharing its GSI. This module splits them out into their own
table (APAC_PAYMENTS_TABLE) — payment/billing data and application/analysis
data are now fully separate, including their own connection and GSI.

Same "one table, SK prefix distinguishes item kind" design as db/dynamo.py,
just a separate table:
  - Entitlement (one per user):  PK = user_id, SK = "ENTITLEMENT"
  - Payment transaction (many):  PK = user_id, SK = f"PAYMENT#{ts}#{payment_intent_id}"

Needs its own GSI (gsi_payment_intent_id) for the webhook handler's "which
user does this payment_intent_id belong to" lookup — it can no longer
piggyback on the analyses table's gsi_analysis_id now that they're separate
tables, so this uses a plainly-named payment_intent_id GSI key instead of
the polymorphic analysis_id-reuse trick the old shared-table version needed.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

import boto3
from boto3.dynamodb.conditions import Attr, Key
from botocore.exceptions import ClientError
from dotenv import load_dotenv

from db.dynamo import _from_dynamo, _now_iso, _pk, _to_dynamo

load_dotenv()

logger = logging.getLogger(__name__)

# ── Config ───────────────────────────────────────────────────────────────────
TABLE_NAME = os.getenv("APAC_PAYMENTS_TABLE", "apac_payments")
AWS_REGION = os.getenv("AWS_REGION", "ap-southeast-1")
GSI_NAME = "gsi_payment_intent_id"

MOVERSLY_AWS_ACCESS_KEY_ID = os.getenv("MOVERSLY_AWS_ACCESS_KEY_ID")
MOVERSLY_AWS_SECRET_ACCESS_KEY = os.getenv("MOVERSLY_AWS_SECRET_ACCESS_KEY")

# ── Singleton DynamoDB resource — intentionally a SEPARATE connection from
# db.dynamo's, not shared. Mirrors its connection logic (local endpoint vs.
# single-account direct credentials) exactly, so the payments table could
# in principle live in a different AWS region later without touching the
# analyses table's connection at all. ───────────────────────────────────────
_dynamodb = None
_table = None


def _get_payments_table():
    global _dynamodb, _table

    # Single AWS account for this service now — no more STS assume_role
    # cross-account hop, so there are no temporary credentials to expire
    # and refresh. Build the client once and cache it for the life of the
    # process.
    if _table is None:
        kwargs = dict(region_name=AWS_REGION)

        endpoint = os.getenv("DYNAMODB_ENDPOINT_URL")
        if endpoint:
            kwargs["endpoint_url"] = endpoint
            _dynamodb = boto3.resource("dynamodb", **kwargs)
        else:
            _dynamodb = boto3.resource(
                "dynamodb",
                region_name=AWS_REGION,
                aws_access_key_id=MOVERSLY_AWS_ACCESS_KEY_ID,
                aws_secret_access_key=MOVERSLY_AWS_SECRET_ACCESS_KEY,
            )

        _table = _dynamodb.Table(TABLE_NAME)

    return _table


def _entitlement_sk() -> str:
    return "ENTITLEMENT"


def _payment_sk(ts: str, payment_intent_id: str) -> str:
    return f"PAYMENT#{ts}#{payment_intent_id}"


# ── Payment transactions ─────────────────────────────────────────────────────
def save_payment_intent(
    *,
    user_id: str,
    payment_intent_id: str,
    amount: str,
    currency: str,
    status: str,
    description: str = "",
    plan_id: Optional[str] = None,
    is_renewal: bool = False,
) -> None:
    """Create (or overwrite, on retry) the transaction record for one
    Airwallex PaymentIntent. `is_renewal` distinguishes an automatic,
    merchant-initiated renewal charge from a customer-present checkout —
    the webhook handler uses this to know whether a failure should update
    renewal_status (surfaced in the billing UI) versus just being a
    regular declined checkout."""
    table = _get_payments_table()
    now_iso = _now_iso()
    ts_compact = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    item = {
        "PK": _pk(user_id),
        "SK": _payment_sk(ts_compact, payment_intent_id),
        "payment_intent_id": payment_intent_id,  # GSI hash key on this table
        "user_id": user_id,
        "plan_id": plan_id,
        "amount": amount,
        "currency": currency,
        "status": status,
        "description": description,
        "is_renewal": is_renewal,
        # A new checkout payment is only credited once Airwallex's webhook confirms it (see routers/payment_router.py).
        **({"needs_webhook": True} if (not is_renewal and os.getenv("REQUIRE_WEBHOOK_CONFIRMATION", "true").lower() != "false") else {}),
        **({"is_test": True} if os.getenv("AUTOPAY_TEST_MODE", "false").lower() == "true" and plan_id == "starter" else {}),
        "created_at": now_iso,
        "updated_at": now_iso,
    }
    try:
        table.put_item(Item=_to_dynamo(item))
        logger.info(f"[payments_dynamo] saved payment_intent={payment_intent_id} user={user_id} plan={plan_id} status={status} is_renewal={is_renewal}")
    except ClientError as e:
        logger.error(f"[payments_dynamo] save_payment_intent failed: {e.response['Error']}")
        raise


def get_payment_intent(payment_intent_id: str) -> Optional[dict]:
    """Look up a payment transaction record by Airwallex payment_intent_id
    via this table's own GSI — used by the webhook handler (which only
    knows the Airwallex ID, not which user_id/SK it belongs to) and by
    status polling."""
    table = _get_payments_table()
    try:
        resp = table.query(
            IndexName=GSI_NAME,
            KeyConditionExpression=Key("payment_intent_id").eq(payment_intent_id),
        )
        items = resp.get("Items", [])
        return _from_dynamo(items[0]) if items else None
    except ClientError as e:
        logger.error(f"[payments_dynamo] get_payment_intent failed: {e.response['Error']}")
        raise


def update_payment_intent_status(payment_intent_id: str, status: str) -> Optional[dict]:
    """Update a payment transaction's status in place. Returns the updated
    item (so the caller can read user_id off it), or None if not found."""
    item = get_payment_intent(payment_intent_id)
    if not item:
        return None
    table = _get_payments_table()
    try:
        table.update_item(
            Key={"PK": item["PK"], "SK": item["SK"]},
            UpdateExpression="SET #s = :s, updated_at = :u",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": status, ":u": _now_iso()},
        )
        item["status"] = status
        return item
    except ClientError as e:
        logger.error(f"[payments_dynamo] update_payment_intent_status failed: {e.response['Error']}")
        raise


def claim_payment_emails(payment_intent_id: str) -> bool:
    """Atomically mark that the payment emails were sent. True only for the first caller, so the webhook, the
    status poll and the renewal job can never send the same receipt twice."""
    item = get_payment_intent(payment_intent_id)
    if not item:
        return False
    try:
        _get_payments_table().update_item(
            Key={"PK": item["PK"], "SK": item["SK"]},
            UpdateExpression="SET emails_sent_at = :t",
            ConditionExpression="attribute_not_exists(emails_sent_at)",
            ExpressionAttributeValues={":t": _now_iso()},
        )
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            logger.error(f"[payments_dynamo] claim_payment_emails failed: {e.response['Error']}")
        return False


def mark_webhook(payment_intent_id: str, event_type: str, status: str) -> None:
    """Remember the latest webhook Airwallex sent for this payment. A confirmed SUCCEEDED is never overwritten by a late event."""
    item = get_payment_intent(payment_intent_id)
    if not item:
        return
    if str(item.get("webhook_status", "")).upper() == "SUCCEEDED" and str(status).upper() != "SUCCEEDED":
        return
    try:
        _get_payments_table().update_item(
            Key={"PK": item["PK"], "SK": item["SK"]},
            UpdateExpression="SET webhook_event = :e, webhook_status = :s, webhook_at = :t",
            ExpressionAttributeValues={":e": event_type, ":s": str(status).upper(), ":t": _now_iso()},
        )
    except ClientError as e:
        logger.error(f"[payments_dynamo] mark_webhook failed: {e.response['Error']}")


def set_payment_details(payment_intent_id: str, **fields) -> None:
    """Attach what we learned about a payment (why it failed, which card paid) to its record. Never changes the status."""
    fields = {k: v for k, v in fields.items() if v not in (None, "")}
    if not fields:
        return
    item = get_payment_intent(payment_intent_id)
    if not item:
        return
    names = {f"#f{i}": k for i, k in enumerate(fields)}
    values = {f":v{i}": v for i, v in enumerate(fields.values())}
    sets = ", ".join(f"#f{i} = :v{i}" for i in range(len(fields)))
    try:
        _get_payments_table().update_item(
            Key={"PK": item["PK"], "SK": item["SK"]},
            UpdateExpression=f"SET {sets}, updated_at = :u",
            ExpressionAttributeNames=names, ExpressionAttributeValues={**values, ":u": _now_iso()},
        )
    except ClientError as e:
        logger.error(f"[payments_dynamo] set_payment_details failed: {e.response['Error']}")


# Payments made while the autopay TEST MODE was on (Starter at 1.00, 1-day access) are not real money.
_TEST_PRICE = os.getenv("AUTOPAY_TEST_STARTER_PRICE", "1.00")


def is_test_payment(item: dict) -> bool:
    """True for a payment that came from autopay testing: flagged `is_test`, or a Starter charge at the test price (<= 1)."""
    if item.get("is_test"):
        return True
    if item.get("plan_id") != "starter":
        return False
    try:
        return float(item.get("amount")) <= max(float(_TEST_PRICE), 1.0)
    except (TypeError, ValueError):
        return False


def list_user_payments(user_id: str, limit: int = 20, include_test: bool = False) -> list[dict]:
    """Payment transaction history for a user, newest first. Test (autopay-testing) payments are left out unless asked for."""
    table = _get_payments_table()
    try:
        items: list[dict] = []
        kwargs = dict(
            KeyConditionExpression=Key("PK").eq(_pk(user_id)) & Key("SK").begins_with("PAYMENT#"),
            ScanIndexForward=False,
        )
        while True:
            resp = table.query(**kwargs)
            items += [_from_dynamo(i) for i in resp.get("Items", [])]
            if not resp.get("LastEvaluatedKey") or (not include_test and len([i for i in items if not is_test_payment(i)]) >= limit):
                break
            kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
        if not include_test:
            items = [i for i in items if not is_test_payment(i)]
        return items[:limit]
    except ClientError as e:
        logger.error(f"[payments_dynamo] list_user_payments failed: {e.response['Error']}")
        raise


def purge_test_payments(dry_run: bool = True) -> list[dict]:
    """Find (and, when dry_run is False, delete) every test payment record in the table. Entitlements are never touched."""
    table = _get_payments_table()
    found: list[dict] = []
    kwargs = {"FilterExpression": Attr("SK").begins_with("PAYMENT#")}
    try:
        while True:
            resp = table.scan(**kwargs)
            for raw in resp.get("Items", []):
                item = _from_dynamo(raw)
                if is_test_payment(item):
                    found.append({k: item.get(k) for k in ("PK", "SK", "user_id", "payment_intent_id", "plan_id", "amount", "currency", "status", "created_at")})
                    if not dry_run:
                        table.delete_item(Key={"PK": raw["PK"], "SK": raw["SK"]})
            if not resp.get("LastEvaluatedKey"):
                break
            kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
    except ClientError as e:
        logger.error(f"[payments_dynamo] purge_test_payments failed: {e.response['Error']}")
        raise
    return found


# ── Entitlement ──────────────────────────────────────────────────────────────
def set_user_paid(
    *,
    user_id: str,
    is_paid: bool,
    paid_until: Optional[str] = None,
    plan: str = "one_time",
    currency: Optional[str] = None,
    airwallex_customer_id: Optional[str] = None,
    payment_consent_id: Optional[str] = None,
    payment_method_summary: Optional[str] = None,
    auto_renew: Optional[bool] = None,
) -> None:
    """Upsert the user's entitlement record. `paid_until=None` means access
    never expires (a true one-time-forever unlock); set it to an ISO
    timestamp for subscription-style, renewable access.

    The recurring-billing fields (currency, airwallex_customer_id,
    payment_consent_id, payment_method_summary, auto_renew) use
    preserve-on-None semantics — passing None leaves whatever was already
    stored untouched rather than wiping it, since this function gets
    called from several places (checkout, webhook confirmation, the
    renewal scheduler) that each only know about a subset of these
    fields. A naive full overwrite would silently erase a saved payment
    consent the moment any OTHER field got updated for an unrelated reason.
    """
    table = _get_payments_table()
    existing = get_user_entitlement(user_id)
    # paid_since = when this stretch of paid access began (a free user upgrading, or someone coming back after
    # access lapsed). Renewals keep it. The analysis limit uses it to give one fresh run after upgrading.
    paid_since = existing.get("paid_since")
    if is_paid:
        lapsed = not existing.get("is_paid")
        until = existing.get("paid_until")
        if not lapsed and until:
            try:
                u = datetime.fromisoformat(str(until).replace("Z", "+00:00"))
                lapsed = (u if u.tzinfo else u.replace(tzinfo=timezone.utc)) < datetime.now(timezone.utc)
            except ValueError:
                pass
        if lapsed:
            paid_since = _now_iso()
    item = {
        "PK": _pk(user_id),
        "SK": _entitlement_sk(),
        "user_id": user_id,
        "is_paid": is_paid,
        "paid_until": paid_until,
        "plan": plan,
        "currency": currency if currency is not None else existing.get("currency"),
        "airwallex_customer_id": airwallex_customer_id if airwallex_customer_id is not None else existing.get("airwallex_customer_id"),
        "payment_consent_id": payment_consent_id if payment_consent_id is not None else existing.get("payment_consent_id"),
        "payment_method_summary": payment_method_summary if payment_method_summary is not None else existing.get("payment_method_summary"),
        # Defaults to False for a BRAND NEW entitlement record only — once
        # a record exists, its own stored value is preserved unless this
        # call explicitly says otherwise. Turned on by the payment_consent.verified
        # webhook once a real, chargeable consent exists; turned off by
        # cancel_auto_renew (see below) — "cancelled" in the product sense
        # IS auto_renew=False here, not a separate field, since there is
        # no other distinct state a "cancelled" subscription needs beyond
        # "don't attempt future automatic charges for it".
        "auto_renew": auto_renew if auto_renew is not None else existing.get("auto_renew", False),
        "renewal_status": existing.get("renewal_status"),  # only set_renewal_status touches this
        "renewal_failure_reason": existing.get("renewal_failure_reason"),
        "last_renewal_attempt_at": existing.get("last_renewal_attempt_at"),
        "paid_since": paid_since,
        "updated_at": _now_iso(),
    }
    try:
        table.put_item(Item=_to_dynamo(item))
        logger.info(f"[payments_dynamo] entitlement updated user={user_id} is_paid={is_paid} paid_until={paid_until}")
    except ClientError as e:
        logger.error(f"[payments_dynamo] set_user_paid failed: {e.response['Error']}")
        raise


def cancel_auto_renew(user_id: str) -> None:
    """The actual 'Cancel subscription' action: turns off auto_renew so
    the renewal scheduler will never attempt another automatic charge for
    this user, without touching is_paid/paid_until at all — a cancelled
    subscription still runs out its already-paid-for period normally,
    exactly like cancelling a real-world subscription; it just won't
    silently renew into a new billing period."""
    table = _get_payments_table()
    try:
        table.update_item(
            Key={"PK": _pk(user_id), "SK": _entitlement_sk()},
            UpdateExpression="SET auto_renew = :false",
            ExpressionAttributeValues={":false": False},
        )
        logger.info(f"[payments_dynamo] auto_renew cancelled for user={user_id}")
    except ClientError as e:
        logger.error(f"[payments_dynamo] cancel_auto_renew failed: {e.response['Error']}")
        raise


def set_renewal_status(user_id: str, status: str, reason: Optional[str] = None) -> None:
    """status: 'succeeded' | 'failed' | 'pending' — reflects the most
    recent auto-renewal attempt specifically, surfaced in the UI so a
    failed renewal doesn't just silently lapse into 'unpaid' with no
    explanation of what happened."""
    table = _get_payments_table()
    try:
        table.update_item(
            Key={"PK": _pk(user_id), "SK": _entitlement_sk()},
            UpdateExpression="SET renewal_status = :s, renewal_failure_reason = :r, last_renewal_attempt_at = :t",
            ExpressionAttributeValues={":s": status, ":r": reason, ":t": _now_iso()},
        )
        logger.info(f"[payments_dynamo] renewal status for user={user_id}: {status}" + (f" ({reason})" if reason else ""))
    except ClientError as e:
        logger.error(f"[payments_dynamo] set_renewal_status failed: {e.response['Error']}")
        raise


def get_user_id_by_customer_id(airwallex_customer_id: str) -> Optional[str]:
    """Reverse lookup for the payment_consent.verified webhook, whose
    payload only carries Airwallex's own customer_id, never our user_id
    directly. Scan-based — acceptable at this table's actual scale rather
    than maintaining a separate index for a lookup that only runs once
    per user, at first-payment time."""
    table = _get_payments_table()
    try:
        resp = table.scan(
            FilterExpression=Attr("SK").eq(_entitlement_sk()) & Attr("airwallex_customer_id").eq(airwallex_customer_id)
        )
        items = resp.get("Items", [])
        return _from_dynamo(items[0]).get("user_id") if items else None
    except ClientError as e:
        logger.error(f"[payments_dynamo] get_user_id_by_customer_id failed: {e.response['Error']}")
        raise


def list_users_due_for_renewal(within_hours: int = 24) -> list[dict]:
    """Finds every entitlement record that: has auto_renew enabled (i.e.
    has NOT been cancelled), has a verified payment_consent_id to charge
    against, and whose paid_until falls within the next `within_hours`
    (or has already passed — a scheduler run that was briefly down
    shouldn't permanently skip someone's renewal). Scan-based, same
    trade-off as get_user_id_by_customer_id above."""
    table = _get_payments_table()
    cutoff = (datetime.now(timezone.utc) + timedelta(hours=within_hours)).isoformat().replace("+00:00", "Z")
    try:
        resp = table.scan(FilterExpression=Attr("SK").eq(_entitlement_sk()))
        items = [_from_dynamo(i) for i in resp.get("Items", [])]
        due = []
        for item in items:
            if not item.get("auto_renew") or not item.get("payment_consent_id"):
                continue  # not opted in, or cancelled, or never completed a consent-capturing payment
            paid_until = item.get("paid_until")
            if not paid_until:
                continue  # one-time-forever unlocks never renew
            try:
                if paid_until <= cutoff:
                    due.append(item)
            except TypeError:
                continue
        return due
    except ClientError as e:
        logger.error(f"[payments_dynamo] list_users_due_for_renewal failed: {e.response['Error']}")
        raise


def get_user_entitlement(user_id: str) -> dict:
    """Fetch the user's entitlement record. Returns a default 'not paid'
    shape (never raises) if the user has never paid."""
    table = _get_payments_table()
    default = {"user_id": user_id, "is_paid": False, "paid_until": None, "plan": None, "updated_at": None}
    try:
        resp = table.get_item(Key={"PK": _pk(user_id), "SK": _entitlement_sk()})
        item = resp.get("Item")
        return _from_dynamo(item) if item else default
    except ClientError as e:
        logger.error(f"[payments_dynamo] get_user_entitlement failed: {e.response['Error']}")
        raise


def is_user_paid(user_id: str) -> bool:
    """True if the user has active paid access right now (handles
    subscription expiry — paid_until in the past means access lapsed).

    Admins always pass this check, regardless of entitlement — they need
    full, unlocked access to review/edit every user's content (see
    routers/admin_router.py), not the free-preview experience regular
    unpaid users get. Checked first, before touching the entitlement table
    at all."""
    from db.dynamo import is_admin
    if is_admin(user_id):
        return True

    ent = get_user_entitlement(user_id)
    if not ent.get("is_paid"):
        return False
    paid_until = ent.get("paid_until")
    if paid_until is None:
        return True  # one-time-forever unlock, no expiry
    try:
        return datetime.fromisoformat(paid_until.replace("Z", "+00:00")) > datetime.now(timezone.utc)
    except (ValueError, AttributeError):
        # Malformed timestamp — fail closed (treat as not paid) rather than
        # silently granting access on bad data.
        logger.warning(f"[payments_dynamo] unparseable paid_until={paid_until!r} for user={user_id}; denying access")
        return False


# ── Table bootstrap (for local dev / CI) ─────────────────────────────────────
def create_payments_table_if_not_exists() -> None:
    """Creates the payments table (with its GSI) if it doesn't already
    exist. Mirrors db.dynamo.create_table_if_not_exists — called
    separately at startup since this is now a distinct table."""
    table = _get_payments_table()
    try:
        table.load()
        logger.info(f"[payments_dynamo] Table '{TABLE_NAME}' already exists")
        return
    except ClientError as e:
        if e.response["Error"]["Code"] != "ResourceNotFoundException":
            raise

    _dynamodb.create_table(
        TableName=TABLE_NAME,
        BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
            {"AttributeName": "payment_intent_id", "AttributeType": "S"},
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        GlobalSecondaryIndexes=[{
            "IndexName": GSI_NAME,
            "KeySchema": [{"AttributeName": "payment_intent_id", "KeyType": "HASH"}],
            "Projection": {"ProjectionType": "ALL"},
        }],
    )
    _get_payments_table().wait_until_exists()
    logger.info(f"[payments_dynamo] Table '{TABLE_NAME}' created with GSI '{GSI_NAME}'")
