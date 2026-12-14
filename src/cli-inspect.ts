#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { diffVsqx, parseVsqx } from "./vsqx/converter.js";

const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2) {
  console.error("Usage: npm run inspect-vsqx -- <fileA.vsqx> [fileB.vsqx]");
  process.exit(1);
}

const xmlA = fs.readFileSync(path.resolve(args[0]!), "utf8");
if (args.length === 1) {
  console.log(JSON.stringify(parseVsqx(xmlA), null, 2));
} else {
  const xmlB = fs.readFileSync(path.resolve(args[1]!), "utf8");
  console.log(
    JSON.stringify(
      {
        fileA: parseVsqx(xmlA),
        fileB: parseVsqx(xmlB),
        diff: diffVsqx(xmlA, xmlB),
      },
      null,
      2
    )
  );
}
