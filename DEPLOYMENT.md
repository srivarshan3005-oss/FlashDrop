# Deployment (GitHub Pages only)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions** (one-time).
2. Push to `main`. `.github/workflows/ci-deploy.yml` installs, type-checks, lints, audits, runs unit and browser tests, builds, validates `dist/`, and only then deploys to GitHub Pages.
3. The site is served at `https://srivarshan3005-oss.github.io/FlashDrop/`. The Vite base is `/FlashDrop/`; routing is hash based so refreshing any screen works.

No other hosting platform is used or supported. GitHub Pages cannot run servers, which is why signaling is manual.

Deployment is **verified only after** the workflow run succeeds and the URL loads. Check the Actions tab.
