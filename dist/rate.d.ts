export declare class Rate {
    #private;
    forget(): void;
    /** Count one act, and refuse it when there were more than `most` in this minute. */
    count(kind: string, who: string, most: number): void;
    /** Refuse when `most` acts are already counted. */
    check(kind: string, who: string, most: number): void;
}
/**
 * The address that a limit counts for. Each proxy of the operator adds one address at the end of `forwarded`; what stands before those is
 * the word of the caller, and it does not count. One person can use each address of an IPv6 network of 64 bits, so the network counts.
 */
export declare function callerOf(socket: string, forwarded: string | undefined, proxyHops: number): string;
