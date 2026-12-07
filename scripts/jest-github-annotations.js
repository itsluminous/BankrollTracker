/**
 * A Jest reporter for GitHub Actions: each failing test, and each test file that failed to run,
 * becomes an `::error` workflow command, which GitHub stores as an annotation on the check run.
 * jest.config.js adds it only on GitHub Actions, beside the default reporter, and it changes no
 * result or exit code.
 *
 * Jest's own github-actions reporter is not used: it leaves the test name unescaped, so GitHub
 * cuts the name at its first comma (most names here have one), and it writes nothing for a test
 * file that fails to load. GitHub keeps 10 error annotations per step, so past
 * MAX_TEST_ANNOTATIONS failures one last annotation names as many failures as fit in it.
 */
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');

const MAX_TEST_ANNOTATIONS = 9;
// GitHub cuts an annotation's message at about 4096 characters and its title at 255.
const MAX_MESSAGE_CHARS = 4000;
const MAX_TITLE_CHARS = 200;

// The escaping of @actions/core (escapeData, escapeProperty).
const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const clean = (s, max) => {
  const text = stripVTControlCharacters(String(s));
  return text.length > max ? `${text.slice(0, max)}\n[cut at ${max} characters]` : text;
};

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The line of the first `<test file>:<line>:` in the first of `texts` that has one, the file named
 * by its absolute path or by its path from the repository root (Jest prints both).
 */
function lineIn(texts, testFilePath, file) {
  const frame = new RegExp(`(?:${escapeRegExp(testFilePath)}|(?:^|[\\s(])${escapeRegExp(file)}):(\\d+):`, 'm');
  for (const text of texts) {
    const m = text ? frame.exec(text) : null;
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** The message without Jest's and Node's own stack frames, paths from the repository root. */
function tidy(message, rootDir) {
  return message
    .split('\n')
    .filter((l) => !/^\s+at .*(node_modules[\\/]|node:internal|\(<anonymous>\)\s*$)/.test(l))
    .join('\n')
    .split(`${rootDir}/`)
    .join('')
    .trim();
}

class GitHubAnnotationsReporter {
  /** `write` is for the unit test; Jest passes only the first three arguments. */
  constructor(globalConfig, _options, _context, write = (s) => process.stdout.write(s)) {
    this.rootDir = globalConfig.rootDir;
    this.write = write;
    this.failed = [];
  }

  onRunStart() {
    this.failed = [];
  }

  onTestResult(_test, result) {
    const file = path.relative(this.rootDir, result.testFilePath);
    // Colour codes go first: Jest colours stack lines when FORCE_COLOR is set.
    const plain = (text) => (text ? stripVTControlCharacters(String(text)) : text);
    const where = (...texts) => lineIn(texts.map(plain), result.testFilePath, file);
    const error = result.testExecError;
    if (error && result.testResults.length > 0) {
      // The file ran, and something failed outside its tests (an error thrown after a test ended,
      // for example); failureMessage repeats every test failure too, so only the error is told.
      const message = plain(error.stack || error.message || String(error));
      this.annotate(file, where(message), 'Error outside a test', message);
    } else if (error) {
      const message = plain(result.failureMessage || error.message || String(error));
      this.annotate(file, where(message, error.stack), 'Test file failed to run', message);
    }
    for (const t of result.testResults) {
      if (t.status !== 'failed') continue;
      const message = plain(t.failureMessages.join('\n'));
      this.annotate(file, where(message), plain([...t.ancestorTitles, t.title].join(' › ')), message);
    }
  }

  onRunComplete() {
    const n = this.failed.length;
    if (n <= MAX_TEST_ANNOTATIONS) return;
    const listed = [];
    let size = 40;
    for (const name of this.failed) {
      if (size + name.length + 1 > MAX_MESSAGE_CHARS) break;
      listed.push(name);
      size += name.length + 1;
    }
    const head = listed.length === n ? `All ${n} failures:` : `The first ${listed.length} of ${n} failures:`;
    this.command(`title=${escapeProperty(`${n} failures`)}`, stripVTControlCharacters([head, ...listed].join('\n')));
  }

  annotate(file, line, fullTitle, message) {
    const title = fullTitle.length > MAX_TITLE_CHARS ? `${fullTitle.slice(0, MAX_TITLE_CHARS)}…` : fullTitle;
    this.failed.push(`${file} › ${title}`);
    if (this.failed.length > MAX_TEST_ANNOTATIONS) return;
    const props = [`file=${escapeProperty(file)}`, ...(line ? [`line=${line}`] : []), `title=${escapeProperty(title)}`];
    this.command(props.join(','), clean(tidy(message, this.rootDir), MAX_MESSAGE_CHARS));
  }

  command(props, message) {
    this.write(`\n::error ${props}::${escapeData(message)}\n`);
  }

  getLastError() {
    return undefined;
  }
}

module.exports = GitHubAnnotationsReporter;
