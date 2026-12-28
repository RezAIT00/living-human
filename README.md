# Living Human

[Open Living Human](https://rezait00.github.io/living-human/)

Explore an interactive 3D body built with three.js. Watch a step or a bite, isolate a body system, compare a cross-section with a photograph, or follow a skin cell down to its nucleus.

Use a current desktop browser with hardware acceleration and a good graphics card. Chrome or Edge with WebGPU gives the most detail. Allow about 190 MB for the first visit. More detail loads as you explore.

This is an educational showcase. Do not use it for medical decisions. The section viewer includes photographs of donated human tissue.

<p>
  <img src="screens/body.jpg" width="32%" alt="The model at rest">
  <img src="screens/circulation.jpg" width="32%" alt="The heart and blood vessels">
  <img src="screens/cell.jpg" width="32%" alt="Folds inside a mitochondrion">
</p>

## Run locally

With Node.js 22.12 or a newer LTS version installed, open a terminal in the project folder and run

```sh
npm install
npm run dev
```

Open the local link Vite prints. Run `npm run build` to create the static site in `dist/`. The browser unpacks the compressed data directly, so any static web server can serve it.

## Credits

The adapted anatomical atlas is shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). This licence covers the atlas. No licence has been specified for the original application code.

The photographs come from the U.S. National Library of Medicine’s Visible Human Project®. This app does not reflect the most current or accurate NLM data. NLM does not endorse it.

See [credits and licences](CREDITS.md) for the sources, contributors, changes and software notices.

