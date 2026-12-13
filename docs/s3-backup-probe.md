# Native S3 backup: read-only destination probe

This server-side module uses S3 directly, without rclone or an AWS account
for self-hosted S3-compatible storage. The probe accepts a path-style HTTPS
origin from trusted host configuration, not from a user request, and never
follows redirects. The endpoint must have a certificate trusted by the host.
AWS remains optional and uses regional endpoints and a required expected
bucket owner. The probe supports temporary credentials and never returns
credentials. Existing rclone destinations are unchanged.

[HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html)
checks bucket access, not object read/write permissions under the reserved
prefix. The AWS path also checks the expected owner; compatible services do
not make that AWS ownership claim. The probe does not guess whether generic
denial statuses mean an inaccessible or missing bucket.

In the existing **Backups** window, an administrator can select **Check native
S3**. It sends an empty authenticated request; browser-provided endpoints,
bucket names, prefixes and credentials are rejected. Configure one destination
from the host (not from a shell command line, web form, or repository). Set the
following variables in a root-controlled, non-world-readable environment file
for the LightNAS service, then load it through the normal service configuration:

| Variable | Use |
| --- | --- |
| `LIGHTNAS_S3_BACKUP_ENDPOINT` | HTTPS origin for a compatible server; omit for AWS |
| `LIGHTNAS_S3_BACKUP_REGION` | Signing region |
| `LIGHTNAS_S3_BACKUP_BUCKET` | Existing bucket |
| `LIGHTNAS_S3_BACKUP_PREFIX` | Reserved, non-empty backup prefix |
| `LIGHTNAS_S3_BACKUP_OWNER` | Required 12-digit AWS bucket owner; omit for compatible storage |
| `LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID` | Scoped service access key |
| `LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY` | Corresponding service secret |
| `LIGHTNAS_S3_BACKUP_SESSION_TOKEN` | Optional temporary session token |

Use credentials dedicated to the configured destination. This button neither
writes nor schedules backups. Next: test a dedicated object round trip and
verify restored checksums before enabling scheduled backups.
