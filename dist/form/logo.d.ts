export type LogoType = "image/png" | "image/jpeg";
/** The page also asks this for the size that the browser found in the picture. */
export declare const fitsLogo: (width: number, height: number) => boolean;
export declare function isLogo(type: unknown, bytes: Uint8Array): type is LogoType;
