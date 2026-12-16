# Build the source package for a signed LightNAS update

Build from a reviewed commit whose `package.json` already declares the release
version. This script never changes Git, bumps a version, signs, uploads, or
publishes an artifact. A branch name, tag, or mismatched version is refused.

```sh
python3 scripts/build-nas-source-release.py . FULL_COMMIT_SHA VERSION lightnas-VERSION.tar.gz
```

Run from a trusted release workspace with Git and Python 3.11+ installed.
The command prints the pinned commit, version, SHA-256 and byte count after
checking the resulting tree with the same source validator used by the
appliance. It does not overwrite an earlier file; local uncommitted changes
are not in the archive. The signing environment, Control Center publication,
edition access, service recovery and physical qualification remain separate
release gates.
