export interface GenParams {
  seed: number;
  width?: number;
  height?: number;
  complexity?: number;
  density?: number;
  style?: string;
  count?: number;
}

/** Minimal plain-JSON block alias so this package stays independent of @openprint/templates. */
export type TemplateBlock = { type: string; [key: string]: unknown };

export type GenOutput =
  | { type: "text"; content: string }
  | { type: "svg"; content: string }
  | { type: "blocks"; blocks: TemplateBlock[] };

export type GeneratorCategory = "creative" | "text" | "art" | "puzzle" | "technical";

export type GeneratorOutputKind = "text" | "svg" | "blocks" | "mixed";

export interface GeneratorMeta {
  id: string;
  name: string;
  description: string;
  category: GeneratorCategory;
  fictional?: boolean;
  outputs: GeneratorOutputKind;
}
