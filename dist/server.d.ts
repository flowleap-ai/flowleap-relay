import type { Store } from "./store.ts";
export type RelayOptions = {
    store: Store;
    port: number;
    host: string;
    /** How many proxies of the operator stand before the relay. */
    proxyHops: number;
    log: (line: string) => void;
    now?: () => number;
};
export declare function startRelay({ store, port, host, proxyHops, log, now }: RelayOptions): Promise<{
    port: number;
    /** Stop: take no new call and let each open call end. */
    close(): Promise<void>;
}>;
