import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvOf } from '../../src/renderer/asset-csv.ts';

test('a table as CSV: UTF-8 mark, quotes doubled, line breaks kept, and nothing a sheet would run as a formula', () => {
  assert.equal(
    csvOf([
      ['檔案', '說明'],
      ['Assets/箱子.glb', 'say "hi",\nthen go'],
      ['=HYPERLINK("http://x")', ' +1'],
      ['-a', '@b'],
      ['a=b', '2026-12-19'],
    ]),
    '\ufeff"檔案","說明"\r\n"Assets/箱子.glb","say ""hi"",\nthen go"\r\n"\'=HYPERLINK(""http://x"")","\' +1"\r\n"\'-a","\'@b"\r\n"a=b","2026-12-19"\r\n',
  );
});
