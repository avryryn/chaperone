// parse.ts — a tolerant tokenizer + recursive-descent parser for the pandas
// method-chain subset (missing piece (b)). The ONE invariant that matters:
// incomplete input never throws. Half-typed code (`df.groupby("region")[`) and
// empty argument slots (`groupby()`, `[]`) parse to `hole` nodes, not errors —
// that is what lets the statics + UI run "as you type", before anything is
// runnable. Each node carries an `id` (→ InfoMap key) and a source `span`
// (→ Monaco Range).

export type Span = [number, number]; // [startOffset, endOffsetExclusive]

export type Expr =
  | { kind: "load"; id: number; span: Span; file: string | null; fileSpan: Span | null }
  | { kind: "var"; id: number; span: Span; name: string }
  | { kind: "str"; id: number; span: Span; value: string }
  | {
      kind: "call";
      id: number;
      span: Span;
      receiver: Expr;
      method: string;
      methodSpan: Span;
      args: Expr[];
    }
  | { kind: "index"; id: number; span: Span; receiver: Expr; arg: Expr }
  | { kind: "hole"; id: number; span: Span; prov: "empty-hole" };

/** One assignment (or bare expression) statement. `name === null` for a bare
 *  expression line. `rhs` is always present (a `hole` when nothing was typed). */
export interface Stmt {
  id: number;
  span: Span;
  name: string | null;
  nameSpan: Span | null;
  rhs: Expr;
  /** Tokens left on the line after a complete expression. The parser skips
   *  them but records where they were, so the editor can mark them. */
  trailing: Span | null;
}

export interface Program {
  stmts: Stmt[];
}

// --- tokens ------------------------------------------------------------------

type TokType =
  | "ident"
  | "string"
  | "number"
  | "dot"
  | "lparen"
  | "rparen"
  | "lbracket"
  | "rbracket"
  | "equals"
  | "comma"
  | "newline"
  | "eof";

interface Token {
  type: TokType;
  value: string;
  start: number;
  end: number;
}

const PUNCT: Record<string, TokType> = {
  ".": "dot",
  "(": "lparen",
  ")": "rparen",
  "[": "lbracket",
  "]": "rbracket",
  "=": "equals",
  ",": "comma",
};

const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_]/.test(c);
const isDigit = (c: string) => /[0-9]/.test(c);

/** Tolerant scanner: unknown characters are skipped, unterminated strings end
 *  at the line break. Never throws. */
export function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      toks.push({ type: "newline", value: "\n", start: i, end: i + 1 });
      i++;
    } else if (c === " " || c === "\t" || c === "\r") {
      i++;
    } else if (isIdentStart(c)) {
      const start = i;
      while (i < src.length && isIdentPart(src[i])) i++;
      toks.push({ type: "ident", value: src.slice(start, i), start, end: i });
    } else if (isDigit(c)) {
      const start = i;
      while (i < src.length && /[0-9.]/.test(src[i])) i++;
      toks.push({ type: "number", value: src.slice(start, i), start, end: i });
    } else if (c === '"' || c === "'") {
      const start = i;
      i++; // opening quote
      while (i < src.length && src[i] !== c && src[i] !== "\n") i++;
      const value = src.slice(start + 1, i);
      if (i < src.length && src[i] === c) i++; // closing quote (if present)
      toks.push({ type: "string", value, start, end: i });
    } else if (PUNCT[c]) {
      toks.push({ type: PUNCT[c], value: c, start: i, end: i + 1 });
      i++;
    } else {
      i++; // unknown char — skip, stay tolerant
    }
  }
  toks.push({ type: "eof", value: "", start: src.length, end: src.length });
  return toks;
}

// --- parser ------------------------------------------------------------------

export function parse(src: string): Program {
  const toks = tokenize(src);
  let pos = 0;
  let nextId = 0;
  const id = () => nextId++;

  const peek = (k = 0): Token => toks[Math.min(pos + k, toks.length - 1)];
  const at = (t: TokType): boolean => peek().type === t;
  const advance = (): Token => toks[Math.min(pos++, toks.length - 1)];
  /** Consume the token iff it matches; otherwise leave it (tolerant). */
  const accept = (t: TokType): Token | null => (at(t) ? advance() : null);

  const hole = (start: number, end = start): Expr => ({
    kind: "hole",
    id: id(),
    span: [start, end],
    prov: "empty-hole",
  });

  // primary = "pd" "." "read_csv" "(" STRING ")" | IDENT | STRING
  // ponytail: `pd` is matched by name, not bound as a module; `import pandas
  // as pd` aliasing isn't modeled.
  function parsePrimary(): Expr {
    const t = peek();
    if (
      t.type === "ident" && t.value === "pd" &&
      peek(1).type === "dot" && peek(2).type === "ident" && peek(2).value === "read_csv"
    ) return parseLoad();
    if (t.type === "ident") {
      advance();
      return { kind: "var", id: id(), span: [t.start, t.end], name: t.value };
    }
    if (t.type === "string") {
      advance();
      return { kind: "str", id: id(), span: [t.start, t.end], value: t.value };
    }
    // Nothing parseable here (empty RHS, stray token): a hole at the cursor.
    // Do NOT consume — the statement loop skips leftover tokens to the newline.
    return hole(t.start);
  }

  function parseLoad(): Expr {
    const start = advance().start; // "pd"
    advance(); // "."
    let end = advance().end; // "read_csv"
    let file: string | null = null;
    let fileSpan: Span | null = null;
    if (accept("lparen")) {
      if (at("string")) {
        const s = advance();
        file = s.value;
        fileSpan = [s.start, s.end];
        end = s.end;
      }
      const close = accept("rparen");
      if (close) end = close.end;
    }
    return { kind: "load", id: id(), span: [start, end], file, fileSpan };
  }

  // expr = primary ( "." IDENT call-args? | "[" arg "]" )*
  function parseExpr(): Expr {
    let left = parsePrimary();
    while (true) {
      if (at("dot")) {
        advance();
        const m = accept("ident");
        const method = m?.value ?? "";
        const methodSpan: Span = m ? [m.start, m.end] : [peek().start, peek().start];
        let args: Expr[] = [];
        let end = methodSpan[1];
        if (at("lparen")) {
          const parsed = parseCallArgs();
          args = parsed.args;
          end = parsed.end;
        }
        left = {
          kind: "call",
          id: id(),
          span: [left.span[0], end],
          receiver: left,
          method,
          methodSpan,
          args,
        };
      } else if (at("lbracket")) {
        const open = advance();
        let arg: Expr;
        let end = open.end;
        if (at("rbracket")) {
          const close = advance();
          arg = hole(open.end, close.start); // empty slot `[]`
          end = close.end;
        } else {
          arg = parseExpr();
          const close = accept("rbracket");
          end = close ? close.end : arg.span[1]; // tolerant: missing `]`
        }
        left = {
          kind: "index",
          id: id(),
          span: [left.span[0], end],
          receiver: left,
          arg,
        };
      } else {
        break;
      }
    }
    return left;
  }

  /** Parse `( args? )`. An empty pair yields a single `hole` spanning the gap so
   *  the cursor between the parens has a node to inspect. Tolerant of a missing
   *  closing paren. */
  function parseCallArgs(): { args: Expr[]; end: number } {
    const open = advance(); // "("
    if (at("rparen")) {
      const close = advance();
      return { args: [hole(open.end, close.start)], end: close.end };
    }
    const args: Expr[] = [];
    while (!at("rparen") && !at("newline") && !at("eof")) {
      args.push(parseExpr());
      if (!accept("comma")) break;
    }
    const close = accept("rparen");
    const end = close ? close.end : args.length ? args[args.length - 1].span[1] : open.end;
    return { args, end };
  }

  function parseStatement(): Stmt {
    const start = peek().start;
    let name: string | null = null;
    let nameSpan: Span | null = null;
    // assignment iff `IDENT =`
    if (peek().type === "ident" && peek(1).type === "equals") {
      const idTok = advance();
      name = idTok.value;
      nameSpan = [idTok.start, idTok.end];
      advance(); // "="
    }
    const rhs = parseExpr();
    // Tolerant: skip the rest of the line, but keep the span of whatever
    // non-blank text was there (tokens or characters the lexer skipped), so the
    // editor can mark it instead of dropping it silently.
    while (!at("newline") && !at("eof")) advance();
    const rest = src.slice(rhs.span[1], peek().start);
    const lead = rest.length - rest.trimStart().length;
    const trailing: Span | null = rest.trim()
      ? [rhs.span[1] + lead, rhs.span[1] + rest.trimEnd().length]
      : null;
    return { id: id(), span: [start, rhs.span[1]], name, nameSpan, rhs, trailing };
  }

  const stmts: Stmt[] = [];
  while (!at("eof")) {
    if (accept("newline")) continue; // skip blank lines
    stmts.push(parseStatement());
  }
  return { stmts };
}

// --- traversal ---------------------------------------------------------------

/** The innermost node whose span contains `offset` (ties → narrowest, so a
 *  zero-width hole at the cursor wins over its enclosing call). Used to map a
 *  Monaco position to the node under the cursor. */
export function nodeAt(program: Program, offset: number): Expr | null {
  let best: Expr | null = null;
  for (const n of exprNodes(program)) {
    const [s, e] = n.span;
    if (s <= offset && offset <= e) {
      if (!best || e - s < best.span[1] - best.span[0]) best = n;
    }
  }
  return best;
}

/** Depth-first walk over every expression node (receivers/args before parents),
 *  used by the statics walk and offset→node lookup. */
export function* exprNodes(program: Program): Generator<Expr> {
  function* go(e: Expr): Generator<Expr> {
    switch (e.kind) {
      case "call":
        yield* go(e.receiver);
        for (const a of e.args) yield* go(a);
        break;
      case "index":
        yield* go(e.receiver);
        yield* go(e.arg);
        break;
    }
    yield e;
  }
  for (const s of program.stmts) yield* go(s.rhs);
}
