export type LogoType = "image/png" | "image/jpeg";
export declare function isLogo(type: unknown, bytes: Uint8Array): type is LogoType;
