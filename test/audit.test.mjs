import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkAssets, localAssets, parseRules, releaseAssets } from '../src/audit.mjs';

test('rejects duplicate names, paths, invalid limits, and unsupported fields', () => {
  for (const raw of [
    '["a","a"]', '["../secret"]', '["."]', '[]',
    '[{"name":"a","minBytes":2,"maxBytes":1}]', '[{"name":"a","minimum":2}]',
  ]) {
    assert.throws(() => parseRules(raw));
  }
  assert.equal(parseRules('[{"name":"a","minBytes":0,"maxBytes":0}]')[0].minBytes, 0);
});

test('checks actual files without following asset symlinks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'release-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'main.js'), 'export {}');
  await writeFile(join(dir, 'styles.css'), '');
  await mkdir(join(dir, 'manifest.json'));
  await symlink(join(dir, 'main.js'), join(dir, 'redirect.js'));
  const rules = parseRules('["main.js","styles.css","manifest.json","redirect.js","missing.zip"]');
  const report = checkAssets(rules, await localAssets(dir, rules), { type: 'directory' });
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.assets.map(asset => asset.status),
    ['pass', 'too-small', 'not-file', 'not-file', 'missing']);
});

test('paginates release API metadata and flags incomplete and oversized assets', async () => {
  const calls = [];
  const asset = (name, size, state = 'uploaded') => ({ name, size, state });
  const request = async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.equal(options.redirect, 'error');
    if (calls.length === 1) return Response.json({ id: 49 });
    if (calls.length === 2) {
      return Response.json(Array.from({ length: 100 }, (_, i) => asset(`extra-${i}.zip`, 1)));
    }
    return Response.json([asset('main.js', 8), asset('manifest.json', 0, 'open'), asset('styles.css', 3)]);
  };
  const assets = await releaseAssets({ repository: 'owner/repo', tag: 'releases/v1', token: 'fixture', request });
  assert.match(calls[0], /\/releases\/tags\/releases%2Fv1$/);
  assert.match(calls[2], /\/49\/assets\?per_page=100&page=2$/);
  const rules = parseRules('[{"name":"main.js","maxBytes":7},"manifest.json","styles.css"]');
  const report = checkAssets(rules, assets, { type: 'release' });
  assert.deepEqual(report.assets.map(item => item.status), ['too-large', 'incomplete-upload', 'pass']);
});

test('reports inaccessible releases as API errors', async () => {
  await assert.rejects(releaseAssets({
    repository: 'owner/repo', tag: 'v1',
    request: async () => Response.json({}, { status: 404 }),
  }), /release tag \(HTTP 404\)/);
});

test('writes job summary and JSON report before warn or fail exits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'release-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [mode, code] of [['warn', 0], ['fail', 1]]) {
    const output = join(dir, mode);
    const summary = join(dir, `${mode}.md`);
    const child = spawnSync(process.execPath, ['src/index.mjs'], {
      env: {
        ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
        INPUT_ASSETS: '["missing.zip"]', INPUT_DIRECTORY: dir, INPUT_MODE: mode,
      },
      encoding: 'utf8',
    });
    assert.equal(child.status, code, child.stdout + child.stderr);
    const outputs = await readFile(output, 'utf8');
    assert.match(outputs, /status=fail/);
    assert.match(await readFile(summary, 'utf8'), /missing\.zip.*missing/);
    const report = JSON.parse(await readFile(outputs.match(/report-path=(.*)/)[1], 'utf8'));
    assert.equal(report.assets[0].bytes, null);
  }
});
