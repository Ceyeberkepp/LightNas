# Offline NAS stable repository staging

`scripts/stage-update-repositories.mjs` builds two private, separate staging
trees for the AMD64 Linux NAS. It takes reviewed Community and Enterprise
tarballs and signs stable metadata for each. It does not build or inspect what
is inside a package. Use only already qualified artifacts.

```sh
node scripts/stage-update-repositories.mjs \
  --output NEW-PRIVATE-DIRECTORY --version RELEASE-VERSION --arch x64 \
  --expires-at UTC-TIMESTAMP-WITHIN-30-DAYS \
  --community REVIEWED-COMMUNITY.tar.gz --enterprise REVIEWED-ENTERPRISE.tar.gz \
  --key OFFLINE-ED25519-PRIVATE-KEY
```

Test with disposable keys. Never put a release key in Git or logs. The command
never overwrites a prior stage. Only a directory with `STAGING_COMPLETE` and both
verified manifests is eligible for review. Each signed payload binds the tier,
channel, platform, architecture, version, expiry, relative artifact path,
length and SHA-256. A staging directory is not a customer repository.

Control Center must serve the correct signed manifest for the NAS request
tuple. Enforce a valid Enterprise entitlement on both Enterprise metadata and
artifact requests. The query parameter and an unguessable path are not access
controls. Leave the Enterprise tree private; do not place it on a public static
host. Paid Community Support still uses the Community feed. Keep firmware
bundles separate from NAS application artifacts. Client download, package
verification, transactional activation and rollback remain separate work;
this command does not enable the update button or publish anything.

## Independent pre-publication check

On a trusted local copy of the stage, a reviewer can verify both tiers
using the separately pinned public key:

```sh
node scripts/verify-staged-update-repositories.mjs \
  --root STAGED-DIRECTORY --version EXPECTED-RELEASE-VERSION \
  --public-key PINNED-UPDATE-PUBLIC-KEY
```

This read-only check refuses expired, cross-tier or wrongly signed metadata,
missing, tampered or wrongly sized packages, and symlinked artifacts. It
does not execute package code, qualify hardware, check server download
authorization or approve publication.
