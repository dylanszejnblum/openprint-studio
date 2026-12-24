declare module "gifuct-js" {
  export interface GifFrame {
    dims: { top: number; left: number; width: number; height: number };
    patch: Uint8ClampedArray;
    delay: number;
    disposalType: number;
  }
  export interface ParsedGif {
    lsd: { width: number; height: number };
  }
  export function parseGIF(data: ArrayBuffer | Uint8Array): ParsedGif;
  export function decompressFrames(gif: ParsedGif, buildImagePatches: boolean): GifFrame[];
}
