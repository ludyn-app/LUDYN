/** What a member tool answers when a picture (PNG) belongs with the words: the member's CLI is handed both. */
export class AnswerWithPicture {
  readonly value: unknown;
  readonly png: Uint8Array;
  constructor(value: unknown, png: Uint8Array) {
    this.value = value;
    this.png = png;
  }
}
