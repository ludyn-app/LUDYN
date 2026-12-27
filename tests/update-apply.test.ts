import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { applyScript, type ApplyPlan } from '../src/main/update-apply.ts';

// The safety lines of swapping LUDYN's files:
// - the update program waits for its own LUDYN by process id only; it finds no program by name and ends nothing;
// - it only touches the resources folders of the install it was given, which must hold the program itself.

const install = path.join('C:\\', 'Temp', 'ludyn-update-test', 'v010');
const plan: ApplyPlan = {
  pid: 4242,
  installDir: install,
  exe: path.join(install, 'LUDYN-UPDATE-TEST.exe'),
  args: ['--profile=C:\\Temp\\ludyn-update-test\\profile'],
  zip: path.join('C:\\', 'Temp', 'ludyn-update-test', 'profile', 'state', 'updates', '0.1.1', 'update.zip'),
  marker: path.join('C:\\', 'Temp', 'ludyn-update-test', 'profile', 'state', 'updates', 'started-0.1.1'),
};

test('it waits by process id only: the LUDYN it was given, and the new version it started itself', () => {
  const script = applyScript(plan);
  const waits = script.match(/Wait-Process[^\n]*/g) ?? [];
  assert.equal(waits.length, 2);
  assert.match(waits[0]!, /^Wait-Process -Id 4242 /);
  assert.match(waits[1]!, /^Wait-Process -Id \$started\.Id /);
});

// Apart from the one new version it started itself, it ends no program; it never looks a program up by name.
test('it ends no program except the one new version it started itself, and only after the 90 s wait', () => {
  const script = applyScript(plan);
  const lower = script.toLowerCase();
  for (const word of ['taskkill', 'kill', '-name', 'get-ciminstance', 'wmic', 'tasklist', '-processname']) assert.ok(!lower.includes(word), word);
  const stops = script.match(/Stop-Process[^\n]*/g) ?? [];
  assert.deepEqual(stops, ['Stop-Process -Id $started.Id -Force -ErrorAction SilentlyContinue'], 'exactly one, with that id only');
  const looks = script.match(/Get-Process[^\n;}]*/g) ?? [];
  assert.deepEqual(looks.map((look) => look.trim()), ['Get-Process -Id $started.Id -ErrorAction Stop'], 'looked up by that id only');
  // $started only ever comes from the Start-Process -PassThru that started the new version.
  const assigned = script.match(/\$started = [^\n;}]*/g) ?? [];
  assert.deepEqual(assigned.filter((line) => line !== '$started = $null').map((line) => line.trim()), ['$started = Start-Process -FilePath $exe -ArgumentList $startArgs -PassThru', '$started = Start-Process -FilePath $exe -PassThru']);
  const waited = script.indexOf("Write-Log 'the new version did not start in 90 s");
  assert.ok(waited > script.indexOf('AddSeconds(90)'));
  assert.ok(script.indexOf('Stop-Process') > waited, 'ended only after waiting 90 s');
  // Only when that id is still the very process it started (same start time).
  const check = script.indexOf('$same.StartTime -eq $startedAt');
  assert.ok(check > waited && check < script.indexOf('Stop-Process'));
});

test('it only renames and removes the resources folders of the install it was given', () => {
  const script = applyScript(plan);
  const removed = [...script.matchAll(/Remove-Item -LiteralPath \$(\w+)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(removed)].sort(), ['failed', 'new', 'old']);
  const renamed = [...script.matchAll(/Rename-Item -LiteralPath \$(\w+) -NewName '([^']+)'/g)].map((match) => `${match[1]}→${match[2]}`);
  assert.deepEqual(renamed, ['resources→resources-old', 'new→resources', 'resources→resources-failed', 'old→resources']);
  for (const name of ['resources', 'new', 'old', 'failed']) assert.match(script, new RegExp(`\\$${name} = Join-Path \\$install '`));
  assert.ok(script.includes(`$install = '${install}'`));
});

test('a program outside the install folder, or no process id, is refused', () => {
  assert.throws(() => applyScript({ ...plan, exe: path.join('C:\\', 'Windows', 'notepad.exe') }), /not in the install folder/);
  assert.throws(() => applyScript({ ...plan, exe: path.join(install, 'sub', 'LUDYN.exe') }), /not in the install folder/);
  for (const pid of [0, -1, 1.5, Number.NaN]) assert.throws(() => applyScript({ ...plan, pid }), /process id/);
});

test('paths with quotes stay inside their strings', () => {
  const odd = path.join('C:\\', "Temp", "it's here");
  const script = applyScript({ ...plan, installDir: odd, exe: path.join(odd, 'LUDYN.exe') });
  assert.ok(script.includes(`$install = 'C:\\Temp\\it''s here'`));
});

test('it waits for the new version to say it started, and otherwise puts the old one back', () => {
  const script = applyScript(plan);
  assert.match(script, /AddSeconds\(90\)/);
  assert.ok(script.includes(['if (Test-Path -LiteralPath $marker) {', '  Remove-Item -LiteralPath $old -Recurse -Force'].join('\n')), 'the old files go only once the new version said it started');
  assert.ok(script.includes(["Rename-Item -LiteralPath $old -NewName 'resources'", "Write-Log 'the old files put back'", "Write-Result 'rolled-back'", 'Start-Ludyn', "Write-Log 'the old version started again'", 'exit 2'].join('\n')), 'otherwise the old ones come back, the old version is started, and both are written down');
});

test('old files still in use: it tries for 30 s, then changes nothing and starts the version it had again', () => {
  const script = applyScript({ ...plan, log: path.join(install, '..', 'apply-log.txt') });
  assert.match(script, /for \(\$try = 0; \$try -lt 60 -and -not \$moved; \$try\+\+\)/);
  assert.ok(script.includes(['  Remove-Item -LiteralPath $new -Recurse -Force', "  Write-Result 'in-use'", '  Start-Ludyn', "  Write-Log 'the old version started again'", '  exit 3'].join('\n')));
  assert.ok(script.includes('apply-log.txt'), 'what it did is written down');
  assert.ok(applyScript(plan).includes('$log = $null'), 'no log asked for: none written');
});

test('each way it ends writes one word for LUDYN to read at its next start', () => {
  const script = applyScript({ ...plan, result: path.join(install, '..', 'result-0.1.1.txt') });
  assert.ok(script.includes('result-0.1.1.txt'));
  for (const [word, exit] of [['no-app', 'exit 1'], ['in-use', 'exit 3'], ['started', 'exit 0'], ['rolled-back', 'exit 2'], ['stuck', 'exit 4']] as const) {
    const at = script.indexOf(`Write-Result '${word}'`);
    assert.ok(at > 0, word);
    const end = script.indexOf(exit, at);
    assert.ok(end > at && end - at < 200, `${word} comes right before ${exit}`);
  }
  assert.ok(applyScript(plan).includes('$result = $null'), 'no result file asked for: none written');
});
