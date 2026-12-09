/**
 * Deterministic validation of the Python source: interpreter discovery and the
 * pip outdated parser.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { launcherSwitch, parsePipOutdated, parsePyList } from '../src/main/pip.js';
import { PIP_INDEXES, findPipIndex, type PythonEnv } from '../src/main/packages.js';

const PY_LIST = [
  ' -V:3.15[-64] *   C:\\Users\\me\\AppData\\Local\\Python\\pythoncore-3.15-64\\python.exe',
  ' -V:Astral\\CPython3.12.14 C:\\Users\\me\\AppData\\Roaming\\uv\\python\\cpython-3.12.14\\python.exe',
  '',
].join('\r\n');

const ENV: PythonEnv = {
  id: 'py-3.15',
  label: 'Python 3.15.2',
  executable: 'C:\\Python315\\python.exe',
  exe: 'py',
  arg: '-3.15',
};

test('py -0p output is parsed into tag + interpreter', () => {
  const list = parsePyList(PY_LIST);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], {
    tag: '3.15[-64]',
    executable: 'C:\\Users\\me\\AppData\\Local\\Python\\pythoncore-3.15-64\\python.exe',
  });
  assert.deepEqual(list[1], {
    tag: 'Astral\\CPython3.12.14',
    executable: 'C:\\Users\\me\\AppData\\Roaming\\uv\\python\\cpython-3.12.14\\python.exe',
  });
});

test('a plain version tag becomes the py version switch', () => {
  assert.deepEqual(launcherSwitch('3.15'), { exe: 'py', arg: '-3.15' });
  assert.deepEqual(launcherSwitch('3.15[-64]'), { exe: 'py', arg: '-3.15' });
  assert.deepEqual(launcherSwitch('3.12.1'), { exe: 'py', arg: '-3.12.1' });
});

test('a company tag is selected with -V:<tag>', () => {
  assert.deepEqual(launcherSwitch('Astral\\CPython3.12.14'), {
    exe: 'py',
    arg: '-V:Astral\\CPython3.12.14',
  });
});

test('pip outdated entries become packages bound to their environment', () => {
  const sample = JSON.stringify([
    { name: 'pytest', version: '8.4.2', latest_version: '9.2.0', latest_filetype: 'wheel' },
    { name: 'pip', version: '26.2.2', latest_version: '26.3', latest_filetype: 'wheel' },
  ]);
  const packages = parsePipOutdated(sample, ENV);
  assert.equal(packages.length, 2);
  assert.deepEqual(packages[0], {
    kind: 'pip',
    key: 'pip:py-3.15::pytest',
    id: 'pytest',
    name: 'pytest',
    current: '8.4.2',
    latest: '9.2.0',
    detail: 'Python 3.15.2',
    env: 'py-3.15',
    envExe: 'py',
    envArg: '-3.15',
    indexUrl: '',
  });
});

test('the reachable Chinese mirrors plus the official index are offered', () => {
  const urls = PIP_INDEXES.map((i) => i.url);
  assert.ok(urls.includes('https://pypi.tuna.tsinghua.edu.cn/simple/'));
  assert.ok(urls.includes('https://mirrors.aliyun.com/pypi/simple/'));
  assert.ok(urls.includes('https://pypi.mirrors.ustc.edu.cn/simple/'));
  assert.equal(PIP_INDEXES[0].url, '', 'the official index adds no -i flag');
  assert.equal(PIP_INDEXES.length, 4);
  // the Douban mirror is gone - it does not answer any more
  assert.ok(!urls.includes('https://pypi.douban.com/simple/'));
});

test('an unknown index falls back to the official one', () => {
  assert.equal(findPipIndex('nope').id, 'default');
  assert.equal(findPipIndex('tuna').url, 'https://pypi.tuna.tsinghua.edu.cn/simple/');
  assert.equal(findPipIndex(undefined).id, 'default');
});

test('the chosen mirror travels with the package', () => {
  const sample = JSON.stringify([
    { name: 'pytest', version: '8.4.2', latest_version: '9.2.0' },
  ]);
  const packages = parsePipOutdated(sample, ENV, 'https://mirrors.aliyun.com/pypi/simple/');
  assert.equal(packages[0].indexUrl, 'https://mirrors.aliyun.com/pypi/simple/');
});

test('empty pip output means nothing is outdated', () => {
  assert.deepEqual(parsePipOutdated('', ENV), []);
  assert.deepEqual(parsePipOutdated('[]', ENV), []);
});

test('broken pip output is reported instead of silently ignored', () => {
  assert.throws(() => parsePipOutdated('not json', ENV));
});
