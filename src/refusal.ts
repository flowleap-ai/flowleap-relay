/** Each answer of the relay that is not a success, with its HTTP status. PROTOCOL.md says what each caller does with it. */
export const REFUSALS = {
  invalid: 400,
  unauthorized: 401,
  not_found: 404,
  answered: 409,
  conflict: 409,
  file_missing: 409,
  not_answered: 409,
  unknown_place: 409,
  closed: 410,
  gone: 410,
  length_required: 411,
  quota: 413,
  too_large: 413,
  too_many_requests: 429,
  fault: 500,
  busy: 503,
  relay_full: 503,
} as const

export class Refusal extends Error {
  code: keyof typeof REFUSALS
  constructor(code: keyof typeof REFUSALS) {
    super(code)
    this.code = code
  }
}
