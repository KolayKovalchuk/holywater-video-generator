/**
 * A small checker for the subset of JSON Schema that fal's OpenAPI files use (type, enum,
 * min/max, required, properties, anyOf, items, $ref). Mapper tests use it to check that what we
 * send is valid for the model, against the schema saved in the repo (ADR 0005).
 */

type Schema = {
  $ref?: string;
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minLength?: number;
  required?: string[];
  properties?: Record<string, Schema>;
  anyOf?: Schema[];
  allOf?: Schema[];
  items?: Schema;
};

export type OpenApi = { components: { schemas: Record<string, Schema> } };

function resolve(api: OpenApi, s: Schema): Schema {
  if (s.$ref) {
    const name = s.$ref.split('/').at(-1)!;
    const target = api.components.schemas[name];
    if (!target) throw new Error(`missing $ref ${s.$ref}`);
    return resolve(api, target);
  }
  if (s.allOf && s.allOf.length === 1) return resolve(api, s.allOf[0]!);
  return s;
}

function typeOk(type: string, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

export function validate(api: OpenApi, schema: Schema, value: unknown, at = '$'): string[] {
  const s = resolve(api, schema);
  if (s.anyOf) {
    const results = s.anyOf.map((alt) => validate(api, alt, value, at));
    return results.some((r) => r.length === 0)
      ? []
      : [`${at}: matches no anyOf branch (${results.flat()[0]})`];
  }
  const errors: string[] = [];
  if (s.type && !typeOk(s.type, value)) return [`${at}: expected ${s.type}, got ${JSON.stringify(value)}`];
  if (s.enum && !s.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} not in enum`);
  if (typeof value === 'number') {
    if (s.minimum !== undefined && value < s.minimum) errors.push(`${at}: below minimum ${s.minimum}`);
    if (s.maximum !== undefined && value > s.maximum) errors.push(`${at}: above maximum ${s.maximum}`);
  }
  if (typeof value === 'string') {
    if (s.maxLength !== undefined && value.length > s.maxLength)
      errors.push(`${at}: longer than ${s.maxLength}`);
    if (s.minLength !== undefined && value.length < s.minLength)
      errors.push(`${at}: shorter than ${s.minLength}`);
  }
  if (s.properties && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const req of s.required ?? []) if (!(req in obj)) errors.push(`${at}.${req}: required`);
    for (const [k, v] of Object.entries(obj)) {
      const prop = s.properties[k];
      if (!prop) errors.push(`${at}.${k}: not in the model's schema`);
      else errors.push(...validate(api, prop, v, `${at}.${k}`));
    }
  }
  if (s.items && Array.isArray(value)) {
    for (const [i, v] of value.entries()) errors.push(...validate(api, s.items, v, `${at}[${i}]`));
  }
  return errors;
}

/** The input and output schemas of a fal model's OpenAPI file. */
export function falSchemas(api: OpenApi): { input: Schema; output: Schema } {
  const names = Object.keys(api.components.schemas);
  const input = names.find((n) => n.endsWith('Input'));
  const output = names.find((n) => n.endsWith('Output'));
  if (!input || !output) throw new Error(`no Input/Output schema in ${names.join(', ')}`);
  return { input: api.components.schemas[input]!, output: api.components.schemas[output]! };
}
