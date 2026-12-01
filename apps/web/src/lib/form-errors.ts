import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiError } from './bff';

/** Shows server-side field errors next to the matching inputs; returns the message for the form alert. */
export function applyServerErrors<T extends FieldValues>(err: unknown, values: T, setError: UseFormSetError<T>): string {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  for (const [field, messages] of Object.entries(err.fields ?? {})) {
    if (messages?.[0] && field in values) setError(field as Path<T>, { message: messages[0] });
  }
  return err.message;
}
