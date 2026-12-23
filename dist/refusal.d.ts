/** Each answer of the relay that is not a success, with its HTTP status. PROTOCOL.md says what each caller does with it. */
export declare const REFUSALS: {
    readonly invalid: 400;
    readonly unauthorized: 401;
    readonly not_found: 404;
    readonly answered: 409;
    readonly conflict: 409;
    readonly file_missing: 409;
    readonly not_answered: 409;
    readonly unknown_place: 409;
    readonly closed: 410;
    readonly gone: 410;
    readonly length_required: 411;
    readonly quota: 413;
    readonly too_large: 413;
    readonly too_many_requests: 429;
    readonly fault: 500;
    readonly relay_full: 503;
};
export declare class Refusal extends Error {
    code: keyof typeof REFUSALS;
    constructor(code: keyof typeof REFUSALS);
}
