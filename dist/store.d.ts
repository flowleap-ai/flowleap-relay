import type { Readable } from "node:stream";
import { type AnswerPost, type FormPost } from "./bodies.ts";
import type { Limits } from "./limits.ts";
type State = "open" | "answered" | "confirmed" | "withdrawn";
type FormRow = {
    id: string;
    credential_id: string;
    state: State;
    post_hash: string;
    ends_at: number;
    answered_at: number | null;
    answered_link: string | null;
    answer_hash: string | null;
};
/** One link with its form: what each call of a person needs. */
export type Link = Omit<FormRow, "id" | "post_hash"> & {
    id: string;
    form_id: string;
    opened_at: number | null;
    withdrawn_at: number | null;
};
/** What a caller proved: the credential, and which of its secrets. A change checks both again, because a body can arrive slowly. */
export type Credential = {
    id: string;
    secretHash: Uint8Array;
};
export type StoredFile = {
    path: string;
    size: number;
};
export type LinkView = {
    state: "open";
    endsAt: string;
    key: string;
} | {
    state: "answered";
    answeredAt: string;
    by: "you";
} | {
    state: "answered";
    answeredAt: string;
    by: "other";
    linkId: string;
    key: string;
    notice: string;
} | {
    state: "closed";
    endsAt: string;
};
/** What one sweep did. */
export type Swept = {
    forms: number;
    files: number;
    answersLost: number;
    clockJumped: boolean;
};
type StoreOptions = {
    data: string;
    limits: Limits;
    now: () => number;
    /** A clock that nobody can set, in milliseconds. */
    monotonic?: () => number;
};
export declare class Store {
    #private;
    readonly limits: Limits;
    constructor({ data, limits, now, monotonic }: StoreOptions);
    close(): void;
    /** Throws when the database does not answer. */
    check(): void;
    createCredential(): string;
    /** A new secret for the same firm: the old one stops at once, and the forms stay. */
    renewCredential(id: string): string;
    /** The firm and each of its links stop at once, and its forms are deleted. */
    endCredential(id: string, options?: {
        deleteAnswers: boolean;
    }): void;
    credentials(): {
        id: string;
        createdAt: string;
        endedAt: string | null;
        forms: number;
        answersNotConfirmed: number;
    }[];
    /** The credential that a caller proves, or null. */
    credentialOf(bearer: string): Credential | null;
    /** The body of a post. It also takes the room of the answer. A repeated post needs no room. */
    receivePost({ id }: Credential, formId: string, size: number, content: Readable): Promise<string>;
    post(credential: Credential, formId: string, post: FormPost): {
        created: boolean;
        state: State;
    };
    /**
     * One page of the events of a firm, or of those that wait for it. An old copy of the volume can give a new event a number that the firm
     * already saw, so the firm reads what waits from 0 each time. A new event has the highest number, so no page misses it.
     */
    events(credentialId: string, after: number, which?: "all" | "waiting"): {
        events: {
            seq: number;
            type: string;
            formId: string;
            linkId: string;
            at: string;
        }[];
        next: number;
        more: boolean;
    };
    answer(credentialId: string, formId: string): {
        linkId: string | null;
        answeredAt: string;
        files: {
            id: string;
            size: number;
        }[];
    };
    answerBytes(credentialId: string, formId: string): StoredFile;
    /** A file of the sent answer. An upload that is not in an answer is not there for the firm. */
    file(credentialId: string, formId: string, fileId: string): StoredFile;
    /**
     * The firm has the answer with this digest. Now the form, the answer and the files go. The other links keep their key, and the notice of
     * the link that answered stays, so that each of them can still show who answered.
     */
    confirm(credential: Credential, formId: string, digest: string): {
        state: State;
    };
    withdraw(credential: Credential, formId: string): {
        state: State;
    };
    /** One link stops. An answer that it sent stays, with its notice for the other links, and the last link of an open form takes the form with it. */
    withdrawLink(credential: Credential, formId: string, linkId: string): {
        state: State;
    };
    /** The link that a caller proves with its token. The store has only the digest of the token, which is the id of the link. */
    linkOf(token: string): Link | null;
    /** What the page of this link shows. "closed" does not say if the firm withdrew the link or if its end came. */
    view(link: Link): LinkView;
    /** The sealed form. Only `view` gives the key for it, so `view` counts as the opening. */
    form(link: Link): StoredFile;
    upload(link: Link, fileId: string, size: number, content: Readable): Promise<{
        created: boolean;
    }>;
    removeUpload(link: Link, fileId: string): void;
    receiveAnswer(size: number, content: Readable): Promise<string>;
    /** Refuse a link that can send no answer, before its body arrives. The link that answered may repeat its answer. */
    checkAnswer(link: Link): void;
    /** The first answer wins. The same answer again, for example after a lost response, gives the same result. */
    sendAnswer(link: Link, { answer, files }: AnswerPost): LinkView;
    /**
     * Delete each form 7 days after its end, each upload that no answer took, and each file with no row. An answer that the firm did not
     * confirm goes too, and the firm gets the event "expired".
     */
    sweep(): Swept;
}
export {};
