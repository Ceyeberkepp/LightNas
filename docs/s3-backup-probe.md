# Native S3 backup: read-only destination probe

The new server-side module checks a commercial AWS S3 general-purpose bucket
using a signed [HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html)
request. It uses regional Amazon endpoints only, requires the expected bucket
owner, accepts temporary session credentials, and never follows redirects.
Credentials are passed to the probe in memory and never returned. There is no
new endpoint or UI in this milestone. Existing rclone destinations are unchanged.

A reachable result proves the caller can perform HeadBucket on the expected
bucket. It does not prove object read or write access to the reserved prefix.
AWS can return the same generic status for missing or inaccessible buckets, so
the probe does not guess which occurred.

Next integration: administrator-only setup in the existing Backups window,
using the existing protected credential boundary. Add a small dedicated object
round trip before claiming write or restore readiness. Add independent
upload/restore and checksum verification before activating any scheduled backup.
