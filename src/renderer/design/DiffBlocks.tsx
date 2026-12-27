import { redraftBlocks, type DiffLine } from './redraft-view.ts';

// A whole chapter with its differences drawn as the redraft's are: unchanged headings and paragraphs as they are,
// each change struck with hatching (the version in use) and underlined with a ground (the other version). Read only.
// Used by this chapter's history and by newer on the remote (page 10).

export function DiffBlocks({ lines, testId }: { lines: DiffLine[]; testId: string }) {
  return (
    <>
      {redraftBlocks(lines, []).map((block, index) =>
        block.kind === 'heading' ? (
          block.level === 1 ? null : <h3 key={index}>{block.text}</h3>
        ) : block.kind === 'text' ? (
          <p key={index}>{block.text}</p>
        ) : (
          <div key={index} className="drd__chg" data-testid={testId}>
            {block.gone.length > 0 && (
              <div className="drd__del">
                {block.gone.map((line, at) => (
                  <div key={at} data-blank={line.trim() === '' || undefined}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            )}
            {block.added.length > 0 && (
              <div className="drd__ins">
                {block.added.map((line, at) => (
                  <div key={at} data-blank={line.trim() === '' || undefined}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            )}
          </div>
        ),
      )}
    </>
  );
}
