# Security Policy

## Reporting a vulnerability

Do not open a public issue for a security problem.

This repository is public. Report it privately with GitHub private vulnerability reporting, which is on:

1. Open the repository on GitHub and select the **Security** tab.
2. Select **Report a vulnerability**.
3. Fill in the form and submit it.

Only you and the maintainers can see the report until a fix is published.

## Supported versions

Only the latest release receives security fixes. Older releases are not patched; upgrade to the latest release.

## What to include

- The affected component and version or commit.
- Steps to reproduce, or a proof of concept.
- The impact you expect, for example data exposure or code execution.
- Any mitigation you already know about.

## What to expect

- An acknowledgement of your report.
- A fix developed in private, followed by a release.
- A release note that describes the issue and credits the reporter, unless you ask to stay anonymous.

## Advisories

### GHSA-rr9w-vmjp-9cg9 (Pillow, medium)

- Component: Pillow, pinned as `pillow==13.0.0` in `pyproject.toml` and locked in `uv.lock`.
- Status: no fixed Pillow release exists yet. OSV lists `last_affected` 13.0.0, and 13.0.0 is the newest Pillow release, so a version bump cannot clear the alert.
- Reachability: the repository never calls `ImageMath`. The reader code in `reader/kata_reader/extract.py` (`_encode_png`) converts every image mode other than RGB, RGBA and L before encoding, so a crafted mode "I" TIFF never reaches the pixel arithmetic that the advisory describes.
- Upgrade trigger: on the first Pillow release that the advisory marks fixed, bump the pillow pin in `pyproject.toml` and regenerate `uv.lock` with `uv lock`, then remove this entry.
