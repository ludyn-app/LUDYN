// A stand-in for a user's own MCP server that is a command (tests only): it answers nothing itself, but hands every
// message to the test's HTTP server and gives back what that says, so a test can keep any answer until it lets it go.
//
//   node tests/fixtures/forwarding-mcp.mjs <address>
//
// X_KEY in its environment goes along as the header x-key. Its start is told too, as a message "started". When the
// address breaks the connection off, the program ends, as a server that crashed.

const address = process.argv[2];
const tell = (message) => fetch(address, { method: 'POST', headers: process.env.X_KEY ? { 'x-key': process.env.X_KEY } : {}, body: JSON.stringify(message) });

await tell({ id: 0, method: 'started' });
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    tell(message)
      .then((response) => response.text())
      .then((text) => text && process.stdout.write(`${text}\n`))
      .catch(() => process.exit(1));
  }
});
process.stdin.on('end', () => process.exit(0));
