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

There is no new endpoint or UI yet. Next: wire the probe into administrator
setup in the existing Backups window using its protected credential boundary.
Test a dedicated object round trip before claiming write or restore readiness,
and verify restored checksums before enabling any scheduled backups.
