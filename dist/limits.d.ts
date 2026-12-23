export declare const DEFAULT_LIMITS: {
    /** A sealed form: the letterhead with its logo and font, the cover note and the questions. */
    formBytes: number;
    linksPerForm: number;
    /** A sealed answer without its files. */
    answerBytes: number;
    /** A file as the relay holds it: 25 MB and the bytes that the seal adds. */
    fileBytes: number;
    filesPerLink: number;
    bytesPerLink: number;
    bytesPerForm: number;
    bytesPerCredential: number;
    formsPerCredential: number;
    /** The free space that new forms and uploads leave on the volume, besides the room of one answer for each open form. */
    freeBytes: number;
    /** The free space that an answer leaves, for a confirmation and a withdrawal: they make room. */
    lastBytes: number;
    daysAhead: number;
    daysAfterEnd: number;
    /** The firm can hear for this time that an answer was deleted before it came for it. */
    expiredEventDays: number;
    /** An upload that no answer took is deleted after this time. */
    uploadHours: number;
    eventsPerPage: number;
    /** The limits of rate are for one minute. */
    requestsPerAddress: number;
    failuresPerAddress: number;
    requestsPerCredential: number;
    postsPerCredential: number;
    /** A connection that sends nothing for this time is closed. */
    idleSeconds: number;
    /** A call that takes longer in one of its directions is closed: 25 MB at 250 kbit/s takes 14 minutes. */
    requestSeconds: number;
};
export type Limits = typeof DEFAULT_LIMITS;
/** RELAY_FILE_BYTES sets fileBytes, and so on for each limit. */
export declare function limitsFrom(env: Record<string, string | undefined>): Limits;
export declare function wholeNumber(env: Record<string, string | undefined>, variable: string, otherwise: number): number;
