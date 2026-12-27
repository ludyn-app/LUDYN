import type { ArtReferences } from './art.ts';
import type { StyleBooks } from './style-book.ts';

// The art references tool a member's CLI can call (second version). A member only suggests: the picture is one it took
// with play_screenshot, so the page is one LUDYN let it read (through a window pass); the suggestion waits beside the
// board until the user takes it or not. There is no tool to pin or to put anything on a board (only the user's own act
// in LUDYN's window pins).

const text = { type: 'string' };

export function artTools(art: ArtReferences, styleBooks?: StyleBooks): Array<{ name: string; description: string; inputSchema: Record<string, unknown>; run(memberId: string, args: Record<string, unknown>): unknown }> {
  return [
    {
      name: 'art_suggest',
      description:
        'Suggest a reference picture for an art reference board: the page it came from, why, and a picture you took with play_screenshot. It waits beside the board until the user takes it; you never put it on the board.',
      inputSchema: {
        type: 'object',
        properties: {
          shot_id: { ...text, description: 'The shot_id play_screenshot gave you (a picture of the page, taken by you in this project).' },
          why: { ...text, description: 'Why this one, for the user: one or two sentences.' },
          board: { ...text, description: "The board's name or ID; may be left out when the project has exactly one." },
          site: { ...text, description: "The site's name as the page gives it (optional)." },
          author: { ...text, description: 'The author as the page gives it (optional).' },
          license: { type: 'string', enum: ['unknown', 'cc0', 'ccby', 'ccbysa', 'ccbync', 'bought', 'custom'], description: 'Only what the page clearly says; otherwise unknown.' },
        },
        required: ['shot_id', 'why'],
      },
      run: (memberId, args) => {
        const str = (value: unknown) => (typeof value === 'string' ? value : undefined);
        const made = art.suggest(memberId, { shotId: str(args['shot_id']) ?? '', why: str(args['why']) ?? '', board: str(args['board']), site: str(args['site']), author: str(args['author']), license: str(args['license']) });
        return { suggestion_id: made.id, said: 'Suggested; it waits beside the board until the user takes it or not.' };
      },
    },
    ...(styleBooks
      ? [
          {
            // The style book's draft (third version). Only these fields are kept (B); the version in effect cannot
            // be changed by a member, only replaced by a draft the user takes.
            name: 'style_book_draft',
            description:
              "Give back the style book draft you were asked for: main colours (hex and name), keywords, do, don't, and what each reference is taken for. Only these fields are kept. It turns your quest in; the user takes it after seeing its difference from the version in effect, item by item.",
            inputSchema: {
              type: 'object',
              properties: {
                colours: { type: 'array', items: { type: 'object', properties: { hex: { ...text, description: 'Like #E39A3F.' }, label: { ...text, description: 'What it is for, e.g. warm orange, light.' } }, required: ['hex', 'label'] } },
                keywords: { type: 'array', items: text },
                do: { type: 'array', items: { type: 'object', properties: { text, ref: { ...text, description: 'A reference ID you were given (optional).' } }, required: ['text'] } },
                dont: { type: 'array', items: { type: 'object', properties: { text, ref: { ...text, description: 'A reference ID you were given (optional).' } }, required: ['text'] } },
                takes: { type: 'array', items: { type: 'object', properties: { ref: { ...text, description: 'A reference ID you were given.' }, text }, required: ['ref', 'text'] } },
              },
              required: ['colours', 'keywords'],
            },
            run: (memberId: string, args: Record<string, unknown>) => {
              const made = styleBooks.draft(memberId, args);
              return { version: made.number, said: 'Given back as a draft and turned in; it takes effect only when the user takes it.' };
            },
          },
          {
            // Batch 3: before turning in art work, the member says which references of the style book it compared with
            // and ticks each do / don't. Shown to the user as the member's own word; LUDYN compares the colours itself
            // and gives no verdict.
            name: 'style_book_check',
            description:
              "Before turning in art work for a quest held against a style book: name at most two of its references you compared your work with, and tick each do and don't yes or no. The user sees this as your own word beside your work.",
            inputSchema: {
              type: 'object',
              properties: {
                refs: { type: 'array', items: { ...text, description: 'A reference ID of the style book (not one marked as no AI use).' } },
                ticks: { type: 'array', items: { type: 'object', properties: { item: { ...text, description: "A do or don't exactly as the style book has it." }, has: { type: 'boolean' } }, required: ['item', 'has'] } },
                board: { ...text, description: 'The style book (its board name or ID), when the quest is held against more than one.' },
                quest_id: { ...text, description: 'The quest (optional; by default the one you are working on).' },
              },
              required: ['refs', 'ticks'],
            },
            run: (memberId: string, args: Record<string, unknown>) => {
              const done = styleBooks.check(memberId, args);
              return { said: `Noted against the style book ${done.board}, version ${done.version}; it is shown beside your work when you turn it in.` };
            },
          },
        ]
      : []),
  ];
}
