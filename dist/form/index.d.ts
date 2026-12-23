import { type LogoType } from "./logo.ts";
export { fitsLogo } from "./logo.ts";
/** A change of the schema gets a new number. A page refuses a number that it does not know. */
export declare const CONTENT_VERSION = 1;
export type Language = "en" | "de" | "fr";
/** Some words with one look. `link` is an address with http or https. */
export type Span = {
    text: string;
    bold?: boolean;
    italic?: boolean;
    link?: string;
};
export type Option = {
    id: string;
    label: string;
};
/** The record of a question, as `questionsOf` of the firm app gives it. */
export type Question = {
    id: string;
    label: string;
    required: boolean;
} & ({
    kind: "choice";
    options: Option[];
    multiple: boolean;
} | {
    kind: "text" | "date" | "file";
});
/** One part of the form. The cover note and the questions are in one list, because the firm can write between two questions. */
export type Block = {
    type: "paragraph";
    words: Span[];
} | {
    type: "heading";
    level: 1 | 2 | 3;
    words: Span[];
} | {
    type: "list";
    ordered: boolean;
    items: Span[][];
} | {
    type: "question";
    question: Question;
};
export type Letterhead = {
    name: string;
    /** One line of the address in each line. */
    address: string;
    /** The page takes a font of the device: it loads no font. */
    font: "sans" | "serif";
    /** The bytes of the picture as base64url: at most 512 kB and 16 million pixels. */
    logo: {
        type: LogoType;
        data: string;
    } | null;
};
export type FormContent = {
    version: typeof CONTENT_VERSION;
    /** The language of the words of the page itself. */
    language: Language;
    letterhead: Letterhead;
    title: string;
    /** The person of the firm who asks. */
    from: string;
    blocks: Block[];
    /** The largest file that the firm takes, in bytes. */
    fileBytes: number;
};
/**
 * The value of one question in `Answer.values`, under the id of the question: the ids of the options, the words, a day as YYYY-MM-DD, or the
 * ids of the files in `Answer.files`. A question with no answer has the value null.
 */
export type AnswerValue = string | string[] | null;
export declare const questionsIn: (content: FormContent) => Question[];
/** Only the known fields come back. A value that does not fit the schema throws, with its place. */
export declare function checkContent(value: unknown): FormContent;
export type Problem = "required" | "invalid" | "too_long";
/** What is wrong with a value for this question, or null. The page asks before it sends, and the firm server after it opens an answer. */
export declare function problemOf(question: Question, value: unknown): Problem | null;
