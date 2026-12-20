#!/usr/bin/env node
/**
 * `orange`: an OrangeAgent Account from a terminal, with a key of the Account.
 * Every route of the Account's API and every tool of its MCP Server is one
 * command away (`run.ts`); `orange help` says how.
 */

import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

import { run } from './run.ts';

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  fetch,
  out: (line) => { process.stdout.write(`${line}\n`); },
  err: (line) => { process.stderr.write(`${line}\n`); },
  write: (bytes) => { process.stdout.write(bytes); },
  readFile: async (path) => new Uint8Array(await readFile(path)),
  writeFile: async (path, bytes) => { await writeFile(path, bytes); },
  stdin: () => text(process.stdin),
  spawn: (command, arguments_) => new Promise((resolve) => {
    const child = spawn(command, arguments_, { stdio: 'inherit' });
    child.on('error', (error) => {
      process.stderr.write(`${command} を実行できませんでした: ${error.message}\n`);
      resolve(127);
    });
    child.on('exit', (code) => resolve(code ?? 1));
  }),
});
