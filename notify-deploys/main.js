import { run } from "./notify.js";

process.exitCode = await run(process.env, console.log);
