# Security

## Reporting a problem

Please use GitHub's **private vulnerability reporting** for this repository (Security tab → "Report a vulnerability") rather than a public issue. This is a student project maintained in spare time, so there's no guaranteed response time.

## What's in place

- A Content-Security-Policy allows scripts, styles, fonts and images from this site only (plus images the page generates itself), with no inline scripts or styles, so injected HTML can't run code or load anything from elsewhere.
- Fonts are served from this site, so no request goes to Google Fonts or any other third party. `<meta name="referrer" content="no-referrer">` stops the page address leaking to links you open.
- Anything you typed is escaped before it is put into the page.
- Your data never leaves your browser. There is no server, no account and no analytics.
- Settings in a shared link are only accepted if they match an option in the menus; anything else in the link is ignored.
- Pasted traces are parsed as numbers only and capped at 200,000 accesses so the page stays responsive.
- CI runs `npm audit` on the dependencies, and the browser tests fail if the page triggers any Content-Security-Policy violation.

Dependabot checks for updates to dependencies and GitHub Actions every week.
