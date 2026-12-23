import type { Answer, Notice, OpenedForm } from "./index.ts";
/** Only the known fields come back. */
export declare function checkAnswer(value: unknown): Answer;
export declare function checkNotice(value: unknown): Notice;
export declare function checkForm(value: unknown): OpenedForm;
