// A Claude Code command hook that writes down what it was given (for seeing which hook events fire when a
// tool call is blocked). Usage, as a hook command:
//   node <this file> <log file> <event name>
import { appendFileSync, readFileSync } from 'node:fs';

const [, , logFile, event] = process.argv;
let input = '';
try {
  input = readFileSync(0, 'utf8');
} catch {
  // No standard input.
}
appendFileSync(logFile, JSON.stringify({ event, at: new Date().toISOString(), input: input ? JSON.parse(input) : null }) + '\n');
