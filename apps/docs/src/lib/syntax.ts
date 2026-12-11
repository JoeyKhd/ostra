// Lightweight, zero-dependency syntax tokenizer for the docs site's code blocks.
// Guarantees exact round-trip preservation of every character and whitespace sequence,
// tracking multi-line comments and template literals across lines.

export type TokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "property" | "fn" | "flag" | "type";

export type CodeToken = { readonly kind: TokenKind; readonly text: string };

type Grammar = "js" | "json" | "yaml" | "ini" | "shell" | "sql" | "plain";

const grammarOf = (lang: string): Grammar => {
  switch (lang.trim().toLowerCase()) {
    case "js":
    case "javascript":
    case "mjs":
    case "cjs":
    case "ts":
    case "typescript":
    case "jsx":
    case "tsx":
      return "js";
    case "json":
    case "jsonc":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "ini":
    case "toml":
    case "env":
    case "dotenv":
      return "ini";
    case "sh":
    case "bash":
    case "shell":
    case "console":
    case "powershell":
    case "ps1":
      return "shell";
    case "sql":
      return "sql";
    default:
      return "plain";
  }
};

/** Human-readable language label shown in the code block header strip. */
export const languageLabel = (lang: string): string => {
  const normalized = lang.trim().toLowerCase();
  switch (normalized) {
    case "js":
    case "javascript":
    case "mjs":
    case "cjs":
      return "JavaScript";
    case "ts":
    case "typescript":
      return "TypeScript";
    case "jsx":
      return "JSX";
    case "tsx":
      return "TSX";
    case "json":
    case "jsonc":
      return "JSON";
    case "yaml":
    case "yml":
      return "YAML";
    case "ini":
      return "INI";
    case "toml":
      return "TOML";
    case "env":
    case "dotenv":
      return "Env";
    case "sh":
    case "bash":
    case "shell":
      return "Shell";
    case "console":
      return "Console";
    case "powershell":
    case "ps1":
      return "PowerShell";
    case "sql":
      return "SQL";
    case "text":
    case "":
      return "Text";
    default:
      return lang;
  }
};

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "readonly",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const SQL_KEYWORDS = new Set([
  "ADD",
  "ALL",
  "ALTER",
  "AND",
  "AS",
  "ASC",
  "BY",
  "CREATE",
  "DEFAULT",
  "DELETE",
  "DESC",
  "DROP",
  "EXISTS",
  "FALSE",
  "FROM",
  "GROUP",
  "HAVING",
  "IF",
  "IN",
  "INDEX",
  "INNER",
  "INSERT",
  "INTO",
  "IS",
  "JOIN",
  "KEY",
  "LEFT",
  "LIMIT",
  "NOT",
  "NULL",
  "ON",
  "OR",
  "ORDER",
  "PRIMARY",
  "RETURNING",
  "SELECT",
  "SET",
  "TABLE",
  "TRUE",
  "UNIQUE",
  "UPDATE",
  "VALUES",
  "WHERE",
]);

const SHELL_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "then",
  "until",
  "while",
]);

const YAML_LITERALS = new Set(["true", "false", "null", "~", "yes", "no", "on", "off"]);

const pushToken = (tokens: CodeToken[], kind: TokenKind, text: string): void => {
  if (text.length === 0) {
    return;
  }
  const previous = tokens.at(-1);
  if (previous?.kind === kind) {
    tokens[tokens.length - 1] = { kind, text: previous.text + text };
    return;
  }
  tokens.push({ kind, text });
};

const readQuoted = (line: string, start: number, quote: string): { readonly end: number; readonly closed: boolean } => {
  let index = start + 1;
  while (index < line.length) {
    const ch = line[index];
    if (ch === "\\") {
      index += 2;
      continue;
    }
    if (ch === quote) {
      return { end: index + 1, closed: true };
    }
    index += 1;
  }
  return { end: line.length, closed: false };
};

const isIdentStart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z_$]/.test(ch);
const isIdentChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
const isDigit = (ch: string | undefined): boolean => ch !== undefined && /[0-9]/.test(ch);

type JsState = { inBlockComment: boolean; inTemplate: boolean };

const tokenizeJsLine = (line: string, state: JsState): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  let index = 0;

  while (index < line.length) {
    if (state.inBlockComment) {
      const close = line.indexOf("*/", index);
      if (close === -1) {
        pushToken(tokens, "comment", line.slice(index));
        break;
      }
      pushToken(tokens, "comment", line.slice(index, close + 2));
      index = close + 2;
      state.inBlockComment = false;
      continue;
    }

    if (state.inTemplate) {
      const { end, closed } = readQuoted(line, index - 1, "`");
      pushToken(tokens, "string", line.slice(index, end));
      index = end;
      if (closed) {
        state.inTemplate = false;
      }
      continue;
    }

    const ch = line[index];
    const next = line[index + 1];

    if (ch === "/" && next === "/") {
      pushToken(tokens, "comment", line.slice(index));
      break;
    }
    if (ch === "/" && next === "*") {
      const close = line.indexOf("*/", index + 2);
      if (close === -1) {
        pushToken(tokens, "comment", line.slice(index));
        state.inBlockComment = true;
        break;
      }
      pushToken(tokens, "comment", line.slice(index, close + 2));
      index = close + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const { end, closed } = readQuoted(line, index, ch);
      pushToken(tokens, "string", line.slice(index, end));
      index = end;
      if (ch === "`" && !closed) {
        state.inTemplate = true;
      }
      continue;
    }
    if (isDigit(ch)) {
      let end = index + 1;
      while (end < line.length && /[0-9a-fA-FxXoObB._n]/.test(line[end] ?? "")) {
        end += 1;
      }
      pushToken(tokens, "number", line.slice(index, end));
      index = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = index + 1;
      while (end < line.length && isIdentChar(line[end])) {
        end += 1;
      }
      const word = line.slice(index, end);
      let look = end;
      while (look < line.length && line[look] === " ") {
        look += 1;
      }
      const after = line[look];
      if (JS_KEYWORDS.has(word)) {
        pushToken(tokens, "keyword", word);
      } else if (after === ":" && line[look + 1] !== ":") {
        pushToken(tokens, "property", word);
      } else if (after === "(") {
        pushToken(tokens, "fn", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        pushToken(tokens, "type", word);
      } else {
        pushToken(tokens, "plain", word);
      }
      index = end;
      continue;
    }

    pushToken(tokens, "plain", ch ?? "");
    index += 1;
  }

  return tokens;
};

const tokenizeJsonLine = (line: string): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (ch === "/" && line[index + 1] === "/") {
      pushToken(tokens, "comment", line.slice(index));
      break;
    }
    if (ch === '"') {
      const { end } = readQuoted(line, index, '"');
      let look = end;
      while (look < line.length && line[look] === " ") {
        look += 1;
      }
      pushToken(tokens, line[look] === ":" ? "property" : "string", line.slice(index, end));
      index = end;
      continue;
    }
    if (ch === "-" && isDigit(line[index + 1])) {
      let end = index + 2;
      while (end < line.length && /[0-9.eE+-]/.test(line[end] ?? "")) {
        end += 1;
      }
      pushToken(tokens, "number", line.slice(index, end));
      index = end;
      continue;
    }
    if (isDigit(ch)) {
      let end = index + 1;
      while (end < line.length && /[0-9.eE+-]/.test(line[end] ?? "")) {
        end += 1;
      }
      pushToken(tokens, "number", line.slice(index, end));
      index = end;
      continue;
    }
    const rest = line.slice(index);
    const literal = /^(?:true|false|null)\b/.exec(rest)?.[0];
    if (literal !== undefined) {
      pushToken(tokens, "keyword", literal);
      index += literal.length;
      continue;
    }
    pushToken(tokens, "plain", ch ?? "");
    index += 1;
  }
  return tokens;
};

const tokenizeYamlValue = (text: string, tokens: CodeToken[]): void => {
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "#" && (index === 0 || text[index - 1] === " ")) {
      pushToken(tokens, "comment", text.slice(index));
      return;
    }
    if (ch === '"' || ch === "'") {
      const { end } = readQuoted(text, index, ch);
      pushToken(tokens, "string", text.slice(index, end));
      index = end;
      continue;
    }
    if (ch === "$" && text[index + 1] === "{") {
      const close = text.indexOf("}", index + 2);
      if (close !== -1) {
        pushToken(tokens, "flag", text.slice(index, close + 1));
        index = close + 1;
        continue;
      }
    }
    const trimmed = text.slice(index);
    const numMatch = /^-?\d+(?:\.\d+)?(?=\s|$|[,\]}])/.exec(trimmed)?.[0];
    if (numMatch !== undefined && (index === 0 || /[\s[:,]/.test(text[index - 1] ?? ""))) {
      pushToken(tokens, "number", numMatch);
      index += numMatch.length;
      continue;
    }
    const litMatch = /^(?:true|false|null|yes|no|on|off|~)(?=\s|$|[,\]}])/i.exec(trimmed)?.[0];
    if (litMatch !== undefined && YAML_LITERALS.has(litMatch.toLowerCase()) && (index === 0 || /[\s[:,]/.test(text[index - 1] ?? ""))) {
      pushToken(tokens, "keyword", litMatch);
      index += litMatch.length;
      continue;
    }
    pushToken(tokens, "plain", ch ?? "");
    index += 1;
  }
};

const tokenizeYamlLine = (line: string): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  if (/^\s*#/.test(line)) {
    pushToken(tokens, "comment", line);
    return tokens;
  }
  const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(:(?:\s|$))(.*)$/.exec(line);
  if (keyMatch !== null) {
    pushToken(tokens, "plain", keyMatch[1] ?? "");
    pushToken(tokens, "property", keyMatch[2] ?? "");
    pushToken(tokens, "plain", keyMatch[3] ?? "");
    tokenizeYamlValue(keyMatch[4] ?? "", tokens);
    return tokens;
  }
  tokenizeYamlValue(line, tokens);
  return tokens;
};

const tokenizeIniLine = (line: string): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  if (/^\s*[#;]/.test(line)) {
    pushToken(tokens, "comment", line);
    return tokens;
  }
  if (/^\s*\[[^\]]+\]\s*$/.test(line)) {
    pushToken(tokens, "keyword", line);
    return tokens;
  }
  const kv = /^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/.exec(line);
  if (kv !== null) {
    pushToken(tokens, "plain", kv[1] ?? "");
    pushToken(tokens, "property", kv[2] ?? "");
    pushToken(tokens, "plain", kv[3] ?? "");
    const value = kv[4] ?? "";
    if (/^(?:true|false|yes|no|on|off)$/i.test(value.trim())) {
      pushToken(tokens, "keyword", value);
    } else if (/^-?\d+(?:\.\d+)?$/.test(value.trim())) {
      pushToken(tokens, "number", value);
    } else {
      pushToken(tokens, "string", value);
    }
    return tokens;
  }
  pushToken(tokens, "plain", line);
  return tokens;
};

const tokenizeShellLine = (line: string): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  if (/^\s*#/.test(line)) {
    pushToken(tokens, "comment", line);
    return tokens;
  }
  let index = 0;
  let expectingCommand = true;

  while (index < line.length) {
    const ch = line[index];
    if (ch === " " || ch === "\t") {
      let end = index + 1;
      while (end < line.length && (line[end] === " " || line[end] === "\t")) {
        end += 1;
      }
      pushToken(tokens, "plain", line.slice(index, end));
      index = end;
      continue;
    }
    if (ch === "#" && (index === 0 || line[index - 1] === " " || line[index - 1] === "\t")) {
      pushToken(tokens, "comment", line.slice(index));
      break;
    }
    if (ch === "'" || ch === '"') {
      const { end } = readQuoted(line, index, ch);
      pushToken(tokens, "string", line.slice(index, end));
      index = end;
      expectingCommand = false;
      continue;
    }
    if (ch === "|" || ch === ";" || (ch === "&" && line[index + 1] === "&")) {
      const step = (ch === "&" || ch === "|") && line[index + 1] === ch ? 2 : 1;
      pushToken(tokens, "plain", line.slice(index, index + step));
      index += step;
      expectingCommand = true;
      continue;
    }
    if (ch === "$") {
      let end = index + 1;
      if (line[end] === "{") {
        const close = line.indexOf("}", end + 1);
        end = close === -1 ? line.length : close + 1;
      } else {
        while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? "")) {
          end += 1;
        }
      }
      pushToken(tokens, "flag", line.slice(index, end));
      index = end;
      expectingCommand = false;
      continue;
    }

    let end = index;
    while (end < line.length && !/[\s|;&'"]/.test(line[end] ?? "")) {
      end += 1;
    }
    const word = line.slice(index, end);
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)(=)(.*)$/.exec(word);
    if (assign !== null) {
      pushToken(tokens, "property", assign[1] ?? "");
      pushToken(tokens, "plain", assign[2] ?? "");
      pushToken(tokens, "string", assign[3] ?? "");
    } else if (word.startsWith("-") && word.length > 1) {
      pushToken(tokens, "flag", word);
      expectingCommand = false;
    } else if (expectingCommand) {
      pushToken(tokens, SHELL_KEYWORDS.has(word) ? "keyword" : "keyword", word);
      expectingCommand = word === "sudo" || word === "env" || word === "export";
    } else if (SHELL_KEYWORDS.has(word)) {
      pushToken(tokens, "keyword", word);
    } else {
      pushToken(tokens, "plain", word);
    }
    index = end;
  }

  return tokens;
};

const tokenizeSqlLine = (line: string): readonly CodeToken[] => {
  const tokens: CodeToken[] = [];
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (ch === "-" && line[index + 1] === "-") {
      pushToken(tokens, "comment", line.slice(index));
      break;
    }
    if (ch === "'") {
      const { end } = readQuoted(line, index, "'");
      pushToken(tokens, "string", line.slice(index, end));
      index = end;
      continue;
    }
    if (isDigit(ch)) {
      let end = index + 1;
      while (end < line.length && /[0-9.]/.test(line[end] ?? "")) {
        end += 1;
      }
      pushToken(tokens, "number", line.slice(index, end));
      index = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = index + 1;
      while (end < line.length && isIdentChar(line[end])) {
        end += 1;
      }
      const word = line.slice(index, end);
      pushToken(tokens, SQL_KEYWORDS.has(word.toUpperCase()) ? "keyword" : "plain", word);
      index = end;
      continue;
    }
    pushToken(tokens, "plain", ch ?? "");
    index += 1;
  }
  return tokens;
};

/** Tokenizes `code` into per-line arrays of tokens while preserving every character verbatim. */
export const tokenizeCode = (code: string, lang: string): readonly (readonly CodeToken[])[] => {
  const grammar = grammarOf(lang);
  const lines = code.split("\n");
  switch (grammar) {
    case "js": {
      const state: JsState = { inBlockComment: false, inTemplate: false };
      return lines.map((line) => tokenizeJsLine(line, state));
    }
    case "json":
      return lines.map(tokenizeJsonLine);
    case "yaml":
      return lines.map(tokenizeYamlLine);
    case "ini":
      return lines.map(tokenizeIniLine);
    case "shell":
      return lines.map(tokenizeShellLine);
    case "sql":
      return lines.map(tokenizeSqlLine);
    case "plain":
      return lines.map((line) => (line.length === 0 ? [] : [{ kind: "plain", text: line }]));
    default:
      return grammar satisfies never;
  }
};
