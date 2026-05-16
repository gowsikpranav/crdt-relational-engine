export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface RequestMessage {
  readonly id: number;
  readonly method?: string;
  readonly cmd?: string;
  readonly args?: readonly JsonValue[];
  readonly peer?: string;
  readonly peer_a?: string;
  readonly peer_b?: string;
  readonly sql?: string;
  readonly params?: readonly JsonValue[];
  readonly stmts?: readonly JsonValue[];
}

export interface ResponseMessage {
  readonly id: number;
  readonly ok: boolean;
  readonly result: JsonValue | null;
  readonly error: string | null;
}

export function parseRequest(line: string): RequestMessage {
  const request = JSON.parse(line) as RequestMessage;

  if (!Number.isInteger(request.id)) {
    throw new Error("request id must be an integer");
  }

  return request;
}

export function writeResponse(id: number, ok: boolean, result?: JsonValue | void, error?: string): void {
  const response: ResponseMessage = {
    id,
    ok,
    result: result ?? null,
    error: error ?? null,
  };

  process.stdout.write(`${JSON.stringify(response)}\n`);
}

export function commandName(request: RequestMessage): string {
  const command = request.method ?? request.cmd;

  if (typeof command !== "string") {
    throw new Error("request method/cmd must be a string");
  }

  return command;
}

export function positionalArgs(request: RequestMessage): readonly JsonValue[] {
  return request.args ?? [];
}

export function bindParams(sql: string, params: readonly JsonValue[]): string {
  let paramIndex = 0;
  let inString = false;
  let bound = "";

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];

    if (char === "'") {
      bound += char;

      if (inString && sql[index + 1] === "'") {
        bound += sql[index + 1];
        index += 1;
      } else {
        inString = !inString;
      }

      continue;
    }

    if (char === "?" && !inString) {
      if (paramIndex >= params.length) {
        throw new Error(`not enough SQL parameters for ${sql}`);
      }

      bound += sqlLiteral(params[paramIndex]);
      paramIndex += 1;
      continue;
    }

    bound += char;
  }

  if (paramIndex !== params.length) {
    throw new Error(`too many SQL parameters for ${sql}`);
  }

  return bound;
}

export function asString(value: JsonValue | undefined, name: string): string {
  if (typeof value !== "string") {
    throw new Error(`${name} must be a string`);
  }

  return value;
}

export function asArray(value: JsonValue | undefined, name: string): readonly JsonValue[] {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array`);
  }

  return value;
}

export function asStringArray(value: JsonValue | undefined, name: string): readonly string[] {
  return asArray(value, name).map((item) => asString(item, name));
}

export function formatError(error: unknown): string {
  return error instanceof Error ? error.stack ?? error.message : String(error);
}

function sqlLiteral(value: JsonValue): string {
  if (value === null) {
    return "NULL";
  }

  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`unsupported numeric SQL parameter: ${value}`);
    }

    return String(value);
  }

  if (typeof value === "string") {
    return `'${value.replaceAll("'", "''")}'`;
  }

  throw new Error(`unsupported SQL parameter type: ${JSON.stringify(value)}`);
}
