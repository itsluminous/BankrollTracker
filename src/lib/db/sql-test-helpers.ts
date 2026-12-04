/**
 * Helpers for static checks on the SQL files in this repo (tests only).
 *
 * No Postgres server is available where these tests run, so the schema is
 * checked as text: the file is split into top-level statements (respecting
 * quotes, dollar-quoted bodies and comments), comments are removed, and each
 * statement is lowercased outside string literals with whitespace collapsed,
 * so patterns stay simple and literal values keep their case.
 */
import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

export const REPO_ROOT = join(__dirname, '..', '..', '..');

export const MIGRATION_FILE = 'supabase/migrations/20261205000000_bank_refresh.sql';
export const SETUP_FILE = 'DB_Setup.sql';
export const VERIFY_FILE = 'supabase/verify_20261205_bank_refresh.sql';

export function repoFileExists(rel: string): boolean {
  return existsSync(resolve(REPO_ROOT, rel));
}

export function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

/**
 * Split SQL into top-level statements with comments removed. Semicolons
 * inside single-quoted strings, double-quoted identifiers and dollar-quoted
 * bodies ($$ ... $$, $tag$ ... $tag$) do not end a statement.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? sql.length : nl;
      cur += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      cur += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      cur += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        // Keep the body, but drop comments inside it so patterns ignore them.
        const body = sql.slice(i + tag.length, end === -1 ? sql.length : end);
        cur += tag + stripCommentsOnly(body) + (end === -1 ? '' : tag);
        i = stop;
        continue;
      }
    }
    if (ch === ';') {
      if (cur.trim()) out.push(normalize(cur));
      cur = '';
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) out.push(normalize(cur));
  return out;
}

/** Remove -- and block comments from a function body, keeping strings. */
function stripCommentsOnly(body: string): string {
  let res = '';
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    const next = body[i + 1];
    if (ch === '-' && next === '-') {
      const nl = body.indexOf('\n', i);
      i = nl === -1 ? body.length : nl;
      res += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = body.indexOf('*/', i + 2);
      i = end === -1 ? body.length : end + 2;
      res += ' ';
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < body.length) {
        if (body[j] === "'") {
          if (body[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      res += body.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    res += ch;
    i++;
  }
  return res;
}

/** Lowercase everything except single-quoted string literals. */
function lowerOutsideStrings(sql: string): string {
  return sql
    .split(/('(?:[^']|'')*')/)
    .map((part, i) => (i % 2 === 1 ? part : part.toLowerCase()))
    .join('');
}

/**
 * Lowercase (outside string literals) and collapse whitespace. Spaces before and inside "(", before ")"
 * and around "," are removed; a space after ")" is kept.
 */
export function normalize(stmt: string): string {
  return lowerOutsideStrings(stmt)
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ',')
    .trim();
}

/** Replace single-quoted string literals with '' so keyword checks ignore text. */
export function withoutStrings(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

export function statementsOf(rel: string): string[] {
  return splitStatements(readRepoFile(rel));
}

/** Index of the first statement matching re, or -1. */
export function firstIndex(stmts: string[], re: RegExp): number {
  return stmts.findIndex((s) => re.test(s));
}
