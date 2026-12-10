"""
One-off (safe to re-run): create the RegisteredUsers and TeamMembers groups in the EXISTING Cognito pool and put every
current user in the right one.

    COGNITO_USER_POOL_ID=<pool id> AWS_REGION=<region> python infra/setup_user_groups.py [--dry-run]

  * users with custom:parent_id set          -> TeamMembers
  * everyone else (account owners)           -> RegisteredUsers
  * members of the Admins group are left alone (admins are staff, not customers)

New sign-ups and new team members are put in their group by the app itself.
"""
import os
import sys

import boto3
from botocore.exceptions import ClientError

pool = os.environ.get("COGNITO_USER_POOL_ID") or ""
if not pool:
    sys.exit("Set COGNITO_USER_POOL_ID.")
dry = "--dry-run" in sys.argv
REG, TEAM, ADMIN = os.getenv("COGNITO_REGISTERED_GROUP", "RegisteredUsers"), os.getenv("COGNITO_TEAM_GROUP", "TeamMembers"), os.getenv("COGNITO_ADMIN_GROUP", "Admins")
c = boto3.client("cognito-idp", region_name=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION"))

for g, d in ((REG, "Account owners who signed up"), (TEAM, "Employees added by a registered user")):
    try:
        if not dry:
            c.create_group(UserPoolId=pool, GroupName=g, Description=d)
        print(f"group {g}: created")
    except ClientError as e:
        if e.response["Error"]["Code"] != "GroupExistsException":
            raise
        print(f"group {g}: already exists")

admins = set()
for page in c.get_paginator("list_users_in_group").paginate(UserPoolId=pool, GroupName=ADMIN):
    admins.update(u["Username"] for u in page["Users"])

n = {REG: 0, TEAM: 0}
for page in c.get_paginator("list_users").paginate(UserPoolId=pool):
    for u in page["Users"]:
        name = u["Username"]
        if name in admins:
            continue
        attrs = {a["Name"]: a["Value"] for a in u.get("Attributes", [])}
        g = TEAM if attrs.get("custom:parent_id") else REG
        if not dry:
            c.admin_add_user_to_group(UserPoolId=pool, Username=name, GroupName=g)
        n[g] += 1
print(("would add" if dry else "added"), f"{n[REG]} to {REG} and {n[TEAM]} to {TEAM}")
