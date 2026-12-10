/** The types a dataset's parameter may have, for the server and the web app's dataset editor. */
export const PARAM_TYPES = ['string', 'int', 'float', 'date', 'datetime', 'bool', 'string[]', 'int[]', 'float[]'] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

/** A dataset's parameter as it is declared: its name, type, default and what it is for. */
export interface ParamDeclaration {
  name: string;
  type: ParamType;
  description?: string | undefined;
  default?: string | number | boolean | null | (string | number)[] | undefined;
  required?: boolean | undefined;
}
