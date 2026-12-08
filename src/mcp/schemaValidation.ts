// 工具参数的 JSON Schema 校验（仅覆盖工具定义里用到的关键字）

export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  additionalProperties?: boolean;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  description?: string;
}

type Args = Record<string, unknown>;

function typeOfValue(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function validateValue(schema: JsonSchema, value: unknown, path: string): string | null {
  if (schema.type) {
    const actual = typeOfValue(value);
    const ok = schema.type === actual || (schema.type === 'number' && actual === 'integer');
    if (!ok) return `${path || 'arguments'}: expected ${schema.type}, got ${actual}`;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return `${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path}: must be >= ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path}: must be <= ${schema.maximum}`;
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      return `${path}: must be > ${schema.exclusiveMinimum}`;
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${path}: must have at least ${schema.minItems} item(s)`;
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const error = validateValue(schema.items, value[i], `${path}[${i}]`);
        if (error) return error;
      }
    }
  }
  if (schema.type === 'object' && value && typeof value === 'object') {
    const obj = value as Args;
    for (const key of schema.required ?? []) {
      if (obj[key] === undefined) return `${path ? `${path}.` : ''}${key}: is required`;
    }
    for (const [key, child] of Object.entries(obj)) {
      const propSchema = schema.properties?.[key];
      const childPath = path ? `${path}.${key}` : key;
      if (!propSchema) {
        if (schema.additionalProperties === false) return `${childPath}: unknown argument`;
        continue;
      }
      if (child === undefined) continue;
      const error = validateValue(propSchema, child, childPath);
      if (error) return error;
    }
  }
  return null;
}

export function validateToolArguments(schema: JsonSchema, args: unknown): string | null {
  return validateValue(schema, args ?? {}, '');
}
