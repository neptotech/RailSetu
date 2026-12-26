/** An expected failure with a stable machine-readable code. Anything else becomes a 500. */
export class ApiError extends Error {
  constructor(code, message, status = 400, data = undefined) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

export const invalid = (message) => new ApiError('VALIDATION', message, 422);
export const notFound = (what) => new ApiError('NOT_FOUND', `${what} not found`, 404);
export const forbidden = (message = 'You do not have access to this reservation') =>
  new ApiError('FORBIDDEN', message, 403);
export const holdExpired = () =>
  new ApiError(
    'HOLD_EXPIRED',
    'Your seat hold has ended. Any amount captured for it is refunded in full. Please search again.',
    410,
  );
export const busy = () =>
  new ApiError('CONFLICT_RETRY', 'The system is busy for this train. Please retry.', 409);
