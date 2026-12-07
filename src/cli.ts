#!/usr/bin/env node
import { lineInputFromStream } from "./io.js";
import { main } from "./main.js";
import { homebrewDirs, pathWithHomebrew } from "./setup.js";

if (process.platform !== "darwin") {
  process.stderr.write("Error: traumajunkee-radio runs on macOS only\n");
  process.exitCode = 5;
} else {
  // Homebrew tools must be found by playback too, not only by setup (ISC-51).
  process.env["PATH"] = pathWithHomebrew(process.env["PATH"], homebrewDirs(process.env));
  const stdin = lineInputFromStream(process.stdin);
  // Ctrl-C at a prompt or during a download cancels quietly, as 0.2.0 did.
  process.once("SIGINT", () => {
    process.stderr.write("Cancelled.\n");
    process.exit(0);
  });
  main(process.argv.slice(2), { stdin, stdout: process.stdout, stderr: process.stderr })
    .then((code) => {
      stdin.close();
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      stdin.close();
      process.stderr.write(`Internal error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
