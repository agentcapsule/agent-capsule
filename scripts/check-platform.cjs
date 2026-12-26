// npm invokes this before the platform's shims exist.
if (process.platform === 'win32') {
  if (parseInt(process.versions.node,10)<22 || /^22\.(?:\d|1[0-2])\./.test(process.versions.node)){
    console.error('Native Windows requires Node.js 22.13 or newer. Node 24 is recommended.');
    process.exitCode=1;
  }
}
