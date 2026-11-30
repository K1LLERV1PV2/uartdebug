"use strict";

const fs = require("node:fs");
const path = require("node:path");
for (const file of ["avr-project-format.js", "avr-reference-state.js"]) {
  const source = fs.readFileSync(path.join(__dirname, file));
  const destination = path.join(__dirname, "../public", file);
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(destination) || !source.equals(fs.readFileSync(destination))) {
      process.stderr.write(`The shared browser ${file} module is stale. Run node backend/build-project-format.js.\n`);
      process.exitCode = 1;
    }
  } else fs.writeFileSync(destination, source);
}
