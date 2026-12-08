import type { Project } from '../domain/types';

export interface CommandError {
  readonly code: string;
  readonly message: string;
  /** true: ユーザーの確認があれば実行できる（オプションを付けて再実行する）。 */
  readonly needsConfirmation?: boolean;
}

export type CommandResult<T extends object = object> =
  | ({ readonly ok: true; readonly project: Project; readonly notes?: readonly string[] } & T)
  | { readonly ok: false; readonly error: CommandError };

export function fail(code: string, message: string, needsConfirmation = false): { ok: false; error: CommandError } {
  return { ok: false, error: { code, message, ...(needsConfirmation ? { needsConfirmation } : {}) } };
}
