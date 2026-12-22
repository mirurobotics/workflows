import fs from "node:fs";

import { main } from "./shell.js";

process.exitCode = main(
  process.argv.slice(2),
  (path) => fs.readFileSync(path, "utf8"),
  console.log,
);
