# LightNAS release protection — experimental build tool

A staged binary distribution can be authenticated with an external Ed25519
signature over its exact file inventory. The tool rejects source-map files,
common private-key markers, repository metadata and symbolic links. This
reduces accidental release disclosure and detects modified files; it does
not prevent reverse engineering or make public source code confidential.

Create a clean, dedicated staging directory containing the intended release
and required third-party notices. Keep private signing keys and manifests
outside that directory. Retain debugging artifacts privately. Do not point
the tool at live appliance data, a development checkout or customer files.

```sh
node scripts/release-protection.mjs seal STAGING PRIVATE_KEY_PEM RELEASE_MANIFEST
node scripts/release-protection.mjs verify STAGING PUBLIC_KEY_PEM RELEASE_MANIFEST
```

Distribute the manifest separately with the release. Obtain the verification
key through a trusted channel; never trust a key supplied by the same
unverified archive. Freeze staging during hashing and packaging. Validating
this manifest is not yet integrated into the one-click installer or updater,
and does not enforce licensing. Native LDS parity release builds strip debug
information; debug builds remain unaffected. Licensed proprietary components
may later use conventional obfuscation compatible with diagnostics and
security scanners; keep third-party license obligations intact.
