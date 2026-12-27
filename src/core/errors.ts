/** An error that maps directly onto an API error response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Values the window may put into the text it shows for this code (names, numbers). */
  readonly details: Record<string, string | number> | undefined;

  constructor(status: number, code: string, message: string, details?: Record<string, string | number>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code: string, message: string) => new ApiError(400, code, message);
export const notFound = (code: string, message: string) => new ApiError(404, code, message);
export const conflict = (code: string, message: string) => new ApiError(409, code, message);
export const unprocessable = (code: string, message: string, details?: Record<string, string | number>) => new ApiError(422, code, message, details);
/** Nothing was stored: what opens it did not get to the disk (src/main/unlock-key.ts). */
export const keysNotKept = () => conflict('keys_not_kept', 'This computer has not stored the key that opens this yet, so nothing was saved.');
/** The code for a field that was not given right: extraInstructions → invalid_extra_instructions. */
export const invalidCode = (field: string) => `invalid_${field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;
