#!/usr/bin/env node
/* Turn an admin password into the salted hash the Worker stores.
 *
 * Run this on your own machine. The password is typed here and goes nowhere:
 * only a hash leaves this script, and a hash cannot be turned back into the
 * password. Someone who reads the Worker's secrets still cannot log in as you.
 *
 *   node worker/scripts/hash-password.mjs
 *
 * It prompts without echoing, then prints one line to paste into
 * `wrangler secret put ADMIN_PASSWORD_HASH`.
 */
import { webcrypto as crypto } from 'node:crypto';

/* 600,000 iterations is OWASP's current floor for PBKDF2-HMAC-SHA256. About a
 * quarter-second per attempt: nothing for one person logging in, a wall for
 * anyone grinding guesses against a stolen hash. */
const ITERATIONS = 600_000;
const MIN_LENGTH = 12;

async function derive(password, salt) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  );
  return new Uint8Array(bits);
}

const b64 = (u8) => Buffer.from(u8).toString('base64');

/* Read a line with the terminal's echo turned off, so the password is not left
 * on screen, in the scrollback, or in a screen recording. */
function askSecret(prompt) {
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    const { stdin } = process;
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let buf = '';
    const done = (err, value) => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY) stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write('\n');
      err ? reject(err) : resolve(value);
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(null, buf);
        if (ch === '\u0003') return done(new Error('cancelled'));   // Ctrl-C
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1); // backspace
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const password = await askSecret('New admin password: ');
if (password.length < MIN_LENGTH) {
  console.error(
    `\nRefused: use at least ${MIN_LENGTH} characters. This is the only lock on your business data.`,
  );
  process.exit(1);
}

const again = await askSecret('Again, to be sure:  ');
if (password !== again) {
  console.error('\nThey did not match. Nothing was written.');
  process.exit(1);
}

const salt = crypto.getRandomValues(new Uint8Array(16));
const digest = await derive(password, salt);

process.stdout.write(
  [
    '',
    'Paste this whole line when prompted by:',
    '',
    '  cd worker && npx wrangler secret put ADMIN_PASSWORD_HASH',
    '',
    `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(digest)}`,
    '',
  ].join('\n') + '\n',
);
