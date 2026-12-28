// Loaded only in the CLI child. The two directory IDs collide as Numbers,
// even on hosts where the real filesystem only allocates small IDs.
const fs = require('node:fs');
const {join} = require('node:path');
const {channel} = require('node:diagnostics_channel');
const target = process.env.TEST_ROAM_PROJECT;
const original = fs.lstatSync;
let ino = 2n ** 53n + 1n;
fs.lstatSync = function(path, options) {
  const stat = original(path, options);
  if (path === target && stat?.isDirectory()) stat.ino = options?.bigint ? ino : Number(ino);
  return stat;
};
require('node:module').syncBuiltinESMExports();

if (process.env.TEST_ROAM_REPLACE === '1') {
  channel('agent-capsule.progress').subscribe(event => {
    if (event?.stage !== 'register') return;
    fs.renameSync(target, target + '-original');
    fs.mkdirSync(target);
    fs.writeFileSync(join(target, 'keep.txt'), 'replacement');
    ino -= 1n;
  });
}
