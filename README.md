# Labor Tracker — Live Demo

Interactive demo of a real-time restaurant labor tracker. Step through a dinner
service, send staff home or call someone in, switch between labor dollars and
labor hours, and watch sales versus projected labor update.

**Live demo:** https://oregoncane.github.io/labor-tracker-demo/

Companion demo: [Food Cost Tracker](https://oregoncane.github.io/food-cost-demo/).

All data is sample data for a made-up bistro. Everything runs in your browser; nothing is saved or sent anywhere.

## Run locally

```bash
npm install
npm run dev
```

Built with Vite, React, TypeScript, and Tailwind CSS. Deploy with `./scripts/deploy.sh`, which builds and publishes `dist/` to the `gh-pages` branch that GitHub Pages serves. (`scripts/deploy.yml.example` is an optional GitHub Actions equivalent.)
