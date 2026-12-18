# Release Asset Check

[![CI](https://github.com/bzucker4/release-asset-check/actions/workflows/ci.yml/badge.svg)](https://github.com/bzucker4/release-asset-check/actions/workflows/ci.yml)
[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa)](https://github.com/sponsors/bzucker4)

A successful build can still leave a release without its files. Release Asset Check flags missing, empty, incomplete, or oversized assets and writes a job summary and JSON report.

**Choose where to check.** [Inspect the build directory](#check-build-output-before-uploading) before upload, or [inspect the published release](#check-a-github-release-after-uploading) to catch files that never reached GitHub. Use both when packaging and upload are separate steps.

**One file never reached the release**

![Example for Release Asset Check. main.js, Present. manifest.json, Present. styles.css, Missing.](docs/atlas-example.png)

Require all three files. If the upload omits `styles.css`, inspect the upload step before rebuilding the plugin.

## Check build output before uploading

Add this after your build. Set `directory` to the directory where it puts release assets. For an Obsidian plugin release, use the filenames required by your plugin. Omit `styles.css` if your plugin has no stylesheet.

```yaml
- name: Verify plugin build
  id: assets
  uses: bzucker4/release-asset-check@v1.0.0
  with:
    directory: dist
    assets: '["main.js", "manifest.json", "styles.css"]'
```

File names are exact and case-sensitive. Names must use ASCII letters, digits, periods, underscores, plus signs, or hyphens. Paths, symlinks, and directories cannot satisfy a file requirement. Each file must contain at least one byte by default.

## Check a GitHub Release after uploading

Run this step in the same job after your release upload step. On a `release` event the tag defaults to the event's tag. In jobs triggered by a push or manual dispatch, pass the actual release tag explicitly. Put this check after uploads complete so asynchronously attached files have time to arrive.

```yaml
- name: Verify uploaded assets
  id: release_assets
  uses: bzucker4/release-asset-check@v1.0.0
  with:
    tag: ${{ github.event.release.tag_name }}
    assets: >-
      ["manifest.json", "styles.css",
       {"name":"main.js","minBytes":1,"maxBytes":5000000}]
```

This mode uses the current repository and reads GitHub Release asset metadata with `contents: read`. The built-in workflow token is sufficient when it has access to the release. Source archives GitHub generates automatically do not count as uploaded release assets. This check verifies GitHub's reported file state and byte size. Validating file contents, checksums, or signatures requires a separate step.

## Keep the report

Use the `report-path` output with `actions/upload-artifact`. The condition lets the upload run after a failed audit.

```yaml
- name: Upload release asset audit
  if: ${{ !cancelled() && steps.release_assets.outputs.report-path != '' }}
  uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6
  with:
    name: release-asset-audit
    path: ${{ steps.release_assets.outputs.report-path }}
```

| Input | Behavior |
| --- | --- |
| `assets` | JSON array of names or rules containing `name`, optional `minBytes` and optional `maxBytes`. Bounds are inclusive. |
| `directory` | Run a filesystem check. Relative paths resolve from the workflow workspace. |
| `tag` | Run a GitHub Release check. Optional on a release event. |
| `mode` | Defaults to `fail`. Use `warn` to retain a passing step with a failing audit status. |
| `github-token` | Defaults to the workflow token for release metadata access. |

The `status` output is `pass` or `fail` for a completed audit. The JSON report records the source, file rules, sizes, and result for every required asset. Invalid configuration or a failed API request fails the step because the audit could not run.

Run the tests with `node --test` on Node.js 24. The Action has no package dependencies.

## Support ongoing maintenance

[GitHub Sponsors](https://github.com/sponsors/bzucker4) supports CI coverage and maintenance. This project uses the [MIT license](LICENSE).
