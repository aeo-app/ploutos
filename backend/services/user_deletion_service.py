"""
Permanently delete one customer and everything stored about them. Used by the admin "Delete user" action.

What is removed, in this order (every step is safe to repeat, so a failed delete can simply be run again):
  1. their scheduled social posts          (so nothing is published after the account is gone)
  2. their AWS Cognito account             (they can no longer sign in)
  3. their files in S3                     (uploads/<user>/ and any unfinished chunked upload in tmp/<user>/, every version)
  4. their records in both DynamoDB tables (analyses, calendars, blogs, posters, brand kit, social connections,
                                            page invites they sent, payments / entitlement / saved card references)
  5. their entry in the user registry      (last, so the user stays visible in the admin list until everything else succeeded)
"""
from __future__ import annotations

import logging
import os
from typing import Optional

from boto3.dynamodb.conditions import Attr, Key
from botocore.exceptions import ClientError

logger = logging.getLogger(__name__)

# Partition keys that belong to the system, never to a customer — refuse to treat them as a user id.
_RESERVED = {"REGISTRY", "SCHEDULED_QUEUE", "PAGE_INVITE", ""}


class DeletionError(Exception):
    def __init__(self, step: str, message: str, done: Optional[dict] = None):
        super().__init__(f"{step}: {message}")
        self.step, self.done = step, done or {}


def _delete_keys(table, keys: list[dict]) -> int:
    n = 0
    with table.batch_writer() as bw:
        for k in keys:
            bw.delete_item(Key=k)
            n += 1
    return n


def _query_all(table, **kw) -> list[dict]:
    out, start = [], None
    while True:
        r = table.query(**kw, **({"ExclusiveStartKey": start} if start else {}))
        out += r.get("Items", [])
        start = r.get("LastEvaluatedKey")
        if not start:
            return out


def delete_scheduled_posts(user_id: str) -> int:
    from db.dynamo import SCHEDULED_QUEUE_PK, _get_table
    t = _get_table()
    items = _query_all(t, KeyConditionExpression=Key("PK").eq(SCHEDULED_QUEUE_PK), FilterExpression=Attr("user_id").eq(user_id), ProjectionExpression="PK, SK")
    return _delete_keys(t, [{"PK": i["PK"], "SK": i["SK"]} for i in items])


def delete_page_invites(user_id: str) -> int:
    from db.dynamo import INVITE_PK, _get_table
    t = _get_table()
    items = _query_all(t, KeyConditionExpression=Key("PK").eq(INVITE_PK), FilterExpression=Attr("requested_by_user_id").eq(user_id), ProjectionExpression="PK, SK")
    return _delete_keys(t, [{"PK": i["PK"], "SK": i["SK"]} for i in items])


def delete_partition(table, user_id: str) -> int:
    items = _query_all(table, KeyConditionExpression=Key("PK").eq(user_id), ProjectionExpression="PK, SK")
    return _delete_keys(table, [{"PK": i["PK"], "SK": i["SK"]} for i in items])


def delete_s3_files(user_id: str) -> int:
    """Every object (and every old version / delete marker, on a versioned bucket) under the customer's prefixes."""
    from services.media_upload_service import BUCKET_NAME, _get_s3_client
    s3, removed = _get_s3_client(), 0
    for prefix in (f"uploads/{user_id}/", f"tmp/{user_id}/"):
        token = {}
        while True:
            r = s3.list_object_versions(Bucket=BUCKET_NAME, Prefix=prefix, **token)
            objs = [{"Key": v["Key"], "VersionId": v["VersionId"]} for v in (r.get("Versions", []) + r.get("DeleteMarkers", []))]
            for i in range(0, len(objs), 1000):
                batch = objs[i:i + 1000]
                resp = s3.delete_objects(Bucket=BUCKET_NAME, Delete={"Objects": batch, "Quiet": True})
                if resp.get("Errors"):
                    raise DeletionError("s3", f"{len(resp['Errors'])} file(s) could not be deleted, e.g. {resp['Errors'][0].get('Key')}: {resp['Errors'][0].get('Message')}")
                removed += len(batch)
            if not r.get("IsTruncated"):
                break
            token = {"KeyMarker": r.get("NextKeyMarker"), "VersionIdMarker": r.get("NextVersionIdMarker")}
            token = {k: v for k, v in token.items() if v}
    return removed


def delete_everything(user_id: str) -> dict:
    """Runs all the steps; returns how much was removed from each place. Raises DeletionError on the first failure."""
    user_id = (user_id or "").strip()
    if user_id in _RESERVED or "/" in user_id:
        raise DeletionError("validate", "that is not a customer id")
    from db.dynamo import _REGISTRY_PK, _get_table, _registry_sk
    from db.payments_dynamo import _get_payments_table
    from services import cognito_service
    from core.workspaces import MAX_WORKSPACES, partition_id
    parts = [partition_id(user_id, n) for n in range(1, MAX_WORKSPACES + 1)]      # the account's own data plus every extra domain
    done: dict = {}
    try:
        done["scheduled_posts"] = sum(delete_scheduled_posts(u) for u in parts)
        done["page_invites"] = delete_page_invites(user_id)
    except ClientError as e:
        raise DeletionError("database", str(e), done)
    try:
        from db.dynamo import list_team_members, remove_team_member
        removed = 0
        for m in list_team_members(user_id):
            cognito_service.delete_user_by_sub(m["id"])
            remove_team_member(user_id, m["id"])
            removed += 1
        done["team_members"] = removed
    except cognito_service.CognitoError as e:
        raise DeletionError("cognito", str(e), done)
    try:
        done["cognito_account"] = cognito_service.delete_user_by_sub(user_id)
    except cognito_service.CognitoError as e:
        raise DeletionError("cognito", str(e), done)
    try:
        done["s3_files"] = sum(delete_s3_files(u) for u in parts)
    except DeletionError as e:
        e.done = {**done, **e.done}; raise
    except ClientError as e:
        raise DeletionError("s3", str(e), done)
    try:
        from db.dynamo import _DOMAIN_OWNER_PK, activity_pk
        done["database_records"] = sum(delete_partition(_get_table(), pk) for u in parts for pk in (u, activity_pk(u)))
        claims = _query_all(_get_table(), KeyConditionExpression=Key("PK").eq(_DOMAIN_OWNER_PK), FilterExpression=Attr("owner_id").eq(user_id), ProjectionExpression="PK, SK")
        done["domain_claims"] = _delete_keys(_get_table(), [{"PK": i["PK"], "SK": i["SK"]} for i in claims])
        done["payment_records"] = delete_partition(_get_payments_table(), user_id)
        _get_table().delete_item(Key={"PK": _REGISTRY_PK, "SK": _registry_sk(user_id)})
        done["registry_entry"] = 1
    except ClientError as e:
        raise DeletionError("database", str(e), done)
    logger.warning(f"[admin] PERMANENTLY DELETED user={user_id}: {done}")
    return done
