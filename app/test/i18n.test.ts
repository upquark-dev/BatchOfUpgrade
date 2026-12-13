/**
 * The dictionary is the ONE place where the words live.
 *
 * Three things have to hold, or the app starts to mix the languages:
 *   1. both tables carry the same keys (a missing English text would show the
 *      key instead of a sentence);
 *   2. both tables use the same placeholders (otherwise a sentence loses its
 *      version number in one of the two languages);
 *   3. every key the renderer, the HTML and the main process use really
 *      exists - a typo in a key is a silent empty label on the screen.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LANG,
  DICTIONARIES,
  LANGS,
  dictionary,
  isLang,
  normalizeLang,
  placeholders,
  t,
  type MessageKey,
} from '../src/main/i18n.js';

const SRC = path.resolve(__dirname, '..', '..', 'src');

/** Every key of a dictionary. */
function keysOf(lang: 'zh' | 'en'): string[] {
  return Object.keys(DICTIONARIES[lang]).sort();
}

/** The CJK characters of a text (the Chinese table must have them, the English must not). */
function cjkOf(text: string): string[] {
  return [...text].filter((ch) => /[\u3400-\u9fff\uf900-\ufaff]/.test(ch));
}

test('the app offers Chinese and English', () => {
  assert.deepEqual(LANGS, ['zh', 'en']);
  assert.equal(DEFAULT_LANG, 'zh');
});

test('both tables carry the same keys', () => {
  const zh = keysOf('zh');
  const en = keysOf('en');
  assert.deepEqual(en, zh, 'the English table has a different set of keys');
  assert.ok(zh.length > 50, `the dictionary looks too small: ${zh.length} keys`);
});

test('no message is empty', () => {
  for (const lang of LANGS) {
    for (const [key, text] of Object.entries(DICTIONARIES[lang])) {
      assert.ok(typeof text === 'string', `${lang}.${key} is not a string`);
      assert.ok(text.trim().length > 0, `${lang}.${key} is empty`);
    }
  }
});

test('the English table has no Chinese left in it', () => {
  for (const [key, text] of Object.entries(DICTIONARIES.en)) {
    const chinese = cjkOf(text);
    assert.deepEqual(chinese, [], `en.${key} still contains Chinese: ${text}`);
  }
});

test('both tables use the same placeholders', () => {
  for (const key of keysOf('zh') as MessageKey[]) {
    const zh = placeholders(DICTIONARIES.zh[key]);
    const en = placeholders(DICTIONARIES.en[key]);
    assert.deepEqual(en, zh, `the placeholders of "${key}" differ`);
  }
});

test('the placeholders are filled', () => {
  assert.equal(t('zh', 'sel.count', { count: 3 }), '已选 3 个');
  assert.equal(t('en', 'sel.count', { count: 3 }), '3 selected');
  assert.equal(
    t('en', 'update.available', { version: '1.2.0' }),
    'Can be updated to 1.2.0',
  );
});

test('a placeholder nobody supplied stays visible', () => {
  // a missing parameter must not become "undefined"
  assert.equal(t('en', 'sel.count', {}), '{count} selected');
  assert.equal(t('en', 'sel.count'), '{count} selected');
});

test('an unknown language falls back to the default', () => {
  assert.equal(isLang('zh'), true);
  assert.equal(isLang('en'), true);
  assert.equal(isLang('fr'), false);
  assert.equal(isLang(42), false);
  assert.equal(normalizeLang('fr'), DEFAULT_LANG);
  assert.equal(normalizeLang(undefined), DEFAULT_LANG);
  assert.equal(normalizeLang('en'), 'en');
});

test('the dictionary handed to the renderer is a copy', () => {
  const copy = dictionary('en');
  copy['sel.count'] = 'changed';
  assert.notEqual(DICTIONARIES.en['sel.count'], 'changed');
});

test('every key the renderer uses exists', () => {
  const renderer = fs.readFileSync(path.join(SRC, 'renderer', 'renderer.js'), 'utf8');
  const used = new Set<string>();
  for (const m of renderer.matchAll(/\bt\(\s*'([^']+)'/g)) used.add(m[1]);
  assert.ok(used.size > 30, `only ${used.size} keys found in the renderer`);
  for (const key of used) {
    assert.ok(key in DICTIONARIES.zh, `the renderer uses the unknown key "${key}"`);
  }
});

test('every key the HTML uses exists', () => {
  const html = fs.readFileSync(path.join(SRC, 'renderer', 'index.html'), 'utf8');
  const used = new Set<string>();
  for (const m of html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) used.add(m[1]);
  assert.ok(used.size > 20, `only ${used.size} keys found in the HTML`);
  for (const key of used) {
    assert.ok(key in DICTIONARIES.zh, `the HTML uses the unknown key "${key}"`);
  }
});

test('every key the main process uses exists', () => {
  const dir = path.join(SRC, 'main');
  let count = 0;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const m of text.matchAll(/\bt\(\s*[A-Za-z_$][\w$]*\s*,\s*'([^']+)'/g)) {
      count += 1;
      assert.ok(
        m[1] in DICTIONARIES.zh,
        `${file} uses the unknown key "${m[1]}"`,
      );
    }
  }
  assert.ok(count > 30, `only ${count} keys found in the main process`);
});

test('the renderer has no Chinese words of its own', () => {
  // Every text on the screen is looked up in the dictionary - a Chinese string
  // in the code would stay Chinese when the app runs in English.
  const renderer = fs.readFileSync(path.join(SRC, 'renderer', 'renderer.js'), 'utf8');
  const offenders: string[] = [];
  renderer.split(/\r?\n/).forEach((line, i) => {
    if (!cjkOf(line).length) return;
    const trimmed = line.trim();
    const isComment =
      trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
    if (!isComment) offenders.push(`${i + 1}: ${trimmed}`);
  });
  assert.deepEqual(offenders, [], 'these lines carry Chinese outside a comment');
});

test('the main process has no Chinese words outside of comments either', () => {
  const dir = path.join(SRC, 'main');
  /**
   * Files that may name a tool in its own language.
   *
   * engine.ts matches the wording of winget itself ("无可用升级" is what the
   * Chinese winget prints) - that string belongs to the tool, not to the app.
   */
  const ALLOWED = new Set(['engine.ts']);
  const offenders: string[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    // the dictionary itself is the one place where the Chinese words live
    if (file === 'i18n.ts') continue;
    if (ALLOWED.has(file)) continue;
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!cjkOf(line).length) return;
      const trimmed = line.trim();
      const isComment =
        trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
      if (!isComment) offenders.push(`${file}:${i + 1}: ${trimmed}`);
    });
  }
  assert.deepEqual(offenders, [], 'these lines carry Chinese outside a comment');
});
