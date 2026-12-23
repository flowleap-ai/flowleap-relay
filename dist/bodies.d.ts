import type { Limits } from "./limits.ts";
export type FormPost = {
    endsAt: number;
    form: Buffer;
    links: {
        id: string;
        key: Buffer;
        notice: Buffer;
    }[];
};
export type AnswerPost = {
    answer: Buffer;
    files: string[];
};
export declare const RANDOM_ID: RegExp;
export declare const DIGEST: RegExp;
export declare const formPostLimit: ({ formBytes, linksPerForm }: Limits) => number;
export declare const answerPostLimit: ({ answerBytes, filesPerLink }: Limits) => number;
export declare function readFormPost(body: unknown, limits: Limits): FormPost;
export declare function readAnswerPost(body: unknown, limits: Limits): AnswerPost;
