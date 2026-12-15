# Import Google Photos from a Takeout export

The LightNAS importer copies an already extracted export. It does not sign in
to Google, extract ZIP files, delete original media, or import metadata from
JSON sidecars.

Stage each part under its own private folder. Do not extract multiple archive
parts over each other. Point the configured roots below at the **Google Photos**
directory in each part, at the same folder level, so their album subfolders
land in the same destination. Keep those source folders unchanged while the NAS
is working.

A NAS operator configures the following service settings before opening
**Files & media → Settings → Google Photos import** as an administrator:

- `LIGHTNAS_TAKEOUT_ENABLE=1`
- `LIGHTNAS_TAKEOUT_POOL` and `LIGHTNAS_TAKEOUT_DESTINATION`: absolute paths
  for the approved pool and an existing private import folder below it.
- `LIGHTNAS_TAKEOUT_SOURCE`: the absolute source directory for a single part;
  **or** `LIGHTNAS_TAKEOUT_PARTS`: an ordered JSON array of up to 64 absolute,
  non-overlapping Google Photos directories, one per extracted archive.

For example, the parts setting can contain
`["/staging/part-01/Takeout/Google Photos","/staging/part-02/Takeout/Google Photos"]`.
Do not set both source options. A job copies from the listed parts in order.
Identical files at the same album path count as already present; a different
file at an occupied path counts as a conflict and is left in the source. Files
in different album paths are not deduplicated across the library.
