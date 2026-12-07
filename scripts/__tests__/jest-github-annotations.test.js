/**
 * @jest-environment node
 */
const GitHubAnnotationsReporter = require('../jest-github-annotations');

const ROOT = '/work/repo';
const FILE = `${ROOT}/src/a/__tests__/x.test.ts`;
const OTHER = `${ROOT}/src/b/__tests__/y (1).test.ts`;

function reporter() {
  const out = [];
  return { r: new GitHubAnnotationsReporter({ rootDir: ROOT }, {}, {}, (s) => out.push(s)), out };
}

const failed = (title, message = 'boom', ancestorTitles = ['suite']) => ({ status: 'failed', title, ancestorTitles, failureMessages: [message] });
const passed = (title) => ({ status: 'passed', title, ancestorTitles: ['suite'], failureMessages: [] });
const fileResult = (testResults, extra = {}, testFilePath = FILE) => ({ testFilePath, testResults, ...extra });
const commands = (out) => out.join('').split('\n').filter((l) => l.startsWith('::'));
const failures = (n) => Array.from({ length: n }, (_, i) => failed(`t${i}`));

describe('GitHub annotations reporter', () => {
  it('writes one error per failing test, with the whole name escaped, the file relative and the line from the stack', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([passed('fine'), failed('waits, then: types', `thrown: "Exceeded timeout of 5000 ms"\n    at it (${FILE}:144:3)`)]));
    r.onRunComplete();
    expect(commands(out)).toEqual([
      '::error file=src/a/__tests__/x.test.ts,line=144,title=suite › waits%2C then%3A types::thrown: "Exceeded timeout of 5000 ms"%0A    at it (src/a/__tests__/x.test.ts:144:3)',
    ]);
  });

  it('escapes %, :, commas and newlines in the name, and %, carriage returns and newlines in the message', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([failed('100% a::b,\nc', 'x\r\ny%: z')]));
    expect(commands(out)).toEqual(['::error file=src/a/__tests__/x.test.ts,title=suite › 100%25 a%3A%3Ab%2C%0Ac::x%0D%0Ay%25: z']);
  });

  it('takes the line from the first frame in the test file, by its absolute or relative path, skipping other mentions', () => {
    const { r, out } = reporter();
    const message = `SyntaxError: ${OTHER}: Unexpected token (3:5)\n    at helper (src/lib/h.ts:9:1)\n    at Object.<anonymous> (src/b/__tests__/y (1).test.ts:12:7)`;
    r.onTestResult({}, fileResult([failed('t', message)], {}, OTHER));
    expect(commands(out)[0]).toMatch(/^::error file=src\/b\/__tests__\/y \(1\)\.test\.ts,line=12,title=/);
  });

  it('writes an error for a test file that failed to run, with the line from its stack', () => {
    const { r, out } = reporter();
    r.onTestResult(
      {},
      fileResult([], {
        testExecError: { message: 'Cannot find module', stack: 'Error: Cannot find module\n    at Object.require (src/a/__tests__/x.test.ts:1:1)' },
        failureMessage: '  \u001b[1m● Test suite failed to run\u001b[22m\n\n    Cannot find module x 100%\n',
      }),
    );
    expect(commands(out)).toEqual(['::error file=src/a/__tests__/x.test.ts,line=1,title=Test file failed to run::● Test suite failed to run%0A%0A    Cannot find module x 100%25']);
  });

  it('cuts a long message and says so', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([failed('t', 'a'.repeat(5000))]));
    expect(commands(out)[0].endsWith(`::${'a'.repeat(4000)}%0A[cut at 4000 characters]`)).toBe(true);
  });

  it('annotates exactly 9 failures without a summary', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult(failures(9)));
    r.onRunComplete();
    expect(commands(out)).toHaveLength(9);
  });

  it('at 10 failures over two files annotates the first 9 and names all 10 in one last error', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult(failures(6)));
    r.onTestResult({}, fileResult(failures(4), {}, OTHER));
    r.onRunComplete();
    const c = commands(out);
    expect(c).toHaveLength(10);
    expect(c[8]).toContain('file=src/b/__tests__/y (1).test.ts,title=suite › t2::');
    const names = [...[0, 1, 2, 3, 4, 5].map((i) => `src/a/__tests__/x.test.ts › suite › t${i}`), ...[0, 1, 2, 3].map((i) => `src/b/__tests__/y (1).test.ts › suite › t${i}`)];
    expect(c[9]).toBe(`::error title=10 failures::All 10 failures:%0A${names.join('%0A')}`);
  });

  it('with many failures names as many as fit in 4000 characters and says how many of all', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult(failures(130)));
    r.onRunComplete();
    const c = commands(out);
    expect(c).toHaveLength(10);
    const body = decodeURIComponent(c[9].split('::')[2]);
    const lines = body.split('\n');
    expect(lines[0]).toBe(`The first ${lines.length - 1} of 130 failures:`);
    expect(lines.length - 1).toBeGreaterThan(50);
    expect(lines.length - 1).toBeLessThan(130);
    expect(body.length).toBeLessThanOrEqual(4000);
    expect(lines[1]).toBe('src/a/__tests__/x.test.ts › suite › t0');
  });

  it('tells an error thrown outside the tests of a file that ran once, without repeating its test failures', () => {
    const { r, out } = reporter();
    r.onTestResult(
      {},
      fileResult([failed('t', 'boom in t')], {
        testExecError: { message: '', stack: 'Error: late\n    at later (src/a/__tests__/x.test.ts:40:2)' },
        failureMessage: 'boom in t\n\nError: late',
      }),
    );
    const c = commands(out);
    expect(c).toHaveLength(2);
    expect(c[0]).toBe('::error file=src/a/__tests__/x.test.ts,line=40,title=Error outside a test::Error: late%0A    at later (src/a/__tests__/x.test.ts:40:2)');
    expect(c[1]).toContain('title=suite › t::boom in t');
  });

  it("drops Jest's and Node's own stack frames from the message", () => {
    const { r, out } = reporter();
    const message = `Error: x\n    at Object.<anonymous> (${FILE}:5:1)\n    at Promise (${ROOT}/node_modules/jest-circus/build/a.js:1:1)\n    at node:internal/process/task_queues:95:5\n    at new Promise (<anonymous>)`;
    r.onTestResult({}, fileResult([failed('t', message)]));
    expect(commands(out)[0]).toBe('::error file=src/a/__tests__/x.test.ts,line=5,title=suite › t::Error: x%0A    at Object.<anonymous> (src/a/__tests__/x.test.ts:5:1)');
  });

  it('finds the line and drops frames in a coloured message', () => {
    const { r, out } = reporter();
    const message = `Error: x\n\u001b[2m    at Object.<anonymous> (src/a/__tests__/x.test.ts:7:1)\u001b[22m\n\u001b[2m    at run (${ROOT}/node_modules/jest-circus/build/a.js:1:1)\u001b[22m`;
    r.onTestResult({}, fileResult([failed('t', message)]));
    expect(commands(out)[0]).toBe('::error file=src/a/__tests__/x.test.ts,line=7,title=suite › t::Error: x%0A    at Object.<anonymous> (src/a/__tests__/x.test.ts:7:1)');
  });

  it('does not take the line from another file whose path ends like the test file', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([failed('t', 'Error: x\n    at f (vendor/src/a/__tests__/x.test.ts:9:1)')]));
    expect(commands(out)[0]).toMatch(/^::error file=src\/a\/__tests__\/x\.test\.ts,title=/);
  });

  it('starts each command on a line of its own', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([failed('t')]));
    expect(out).toEqual(['\n::error file=src/a/__tests__/x.test.ts,title=suite › t::boom\n']);
  });

  it('names long-named failures in the summary, cut', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult(Array.from({ length: 10 }, (_, i) => failed(`${i}${'n'.repeat(300)}`))));
    r.onRunComplete();
    expect(decodeURIComponent(commands(out)[9].split('::')[2]).split('\n')[0]).toBe('All 10 failures:');
  });

  it('cuts a long name', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([failed('n'.repeat(300), 'x', [])]));
    expect(commands(out)[0]).toBe(`::error file=src/a/__tests__/x.test.ts,title=${'n'.repeat(200)}…::x`);
  });

  it('writes nothing when every test passes', () => {
    const { r, out } = reporter();
    r.onTestResult({}, fileResult([passed('fine')]));
    r.onRunComplete();
    expect(out).toEqual([]);
  });
});
