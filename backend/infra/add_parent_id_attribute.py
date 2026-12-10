"""
One-off: add the custom:parent_id attribute to the EXISTING Cognito user pool.

Cognito lets you ADD custom attributes to a live pool (you just can't change or remove them later), so no
migration is needed. Run once, with AWS credentials that may call cognito-idp:AddCustomAttributes:

    COGNITO_USER_POOL_ID=<pool id> AWS_REGION=<region> python infra/add_parent_id_attribute.py

Afterwards, in the AWS console open the app client -> Attribute read and write permissions and tick READ for
custom:parent_id (leave WRITE unticked so users can't change it). The app works without this step too: DynamoDB is
the source of truth for the team structure and the Cognito attribute is a mirror for sorting/export.
"""
import os
import sys

import boto3
from botocore.exceptions import ClientError

pool = os.environ.get("COGNITO_USER_POOL_ID") or (sys.argv[1] if len(sys.argv) > 1 else "")
if not pool:
    sys.exit("Set COGNITO_USER_POOL_ID (or pass the pool id as the first argument).")
client = boto3.client("cognito-idp", region_name=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION"))
try:
    client.add_custom_attributes(UserPoolId=pool, CustomAttributes=[{
        "Name": "parent_id", "AttributeDataType": "String", "DeveloperOnlyAttribute": False, "Mutable": True,
        "StringAttributeConstraints": {"MinLength": "0", "MaxLength": "64"}}])
    print("custom:parent_id added.")
except ClientError as e:
    if "already exists" in str(e).lower():
        print("custom:parent_id already exists - nothing to do.")
    else:
        raise
