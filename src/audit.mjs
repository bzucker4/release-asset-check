import { lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';

export class AuditError extends Error {}

export function parseRules(json) {
  let list;
  try {
    list = JSON.parse(json);
  } catch {
    throw new AuditError('assets must be a JSON array.');
  }
  if (!Array.isArray(list) || list.length < 1 || list.length > 100) {
    throw new AuditError('assets must contain between 1 and 100 rules.');
  }
  const names = new Set();
  return list.map((value, index) => {
    const rule = typeof value === 'string' ? { name: value } : value;
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
      Object.keys(rule).some(key => !['name', 'minBytes', 'maxBytes'].includes(key))) {
      throw new AuditError(`Asset rule ${index + 1} has unsupported fields.`);
    }
    const { name, minBytes = 1, maxBytes = null } = rule;
    if (typeof name !== 'string' || !/^[A-Za-z0-9._+-]{1,200}$/.test(name) || ['.', '..'].includes(name)) {
      throw new AuditError(`Asset rule ${index + 1} requires an exact file name without path separators or spaces.`);
    }
    if (names.has(name)) throw new AuditError(`Duplicate requirement for ${name}.`);
    if (!Number.isSafeInteger(minBytes) || minBytes < 0 ||
      (maxBytes !== null && (!Number.isSafeInteger(maxBytes) || maxBytes < minBytes))) {
      throw new AuditError(`Invalid byte limits for ${name}.`);
    }
    names.add(name);
    return { name, minBytes, maxBytes };
  });
}

export async function localAssets(directory, rules) {
  const root = await stat(directory).catch(error => {
    if (error.code === 'ENOENT') throw new AuditError('The local asset directory does not exist.');
    throw error;
  });
  if (!root.isDirectory()) throw new AuditError('directory must point to a directory.');
  const entries = await Promise.all(rules.map(async ({ name }) => {
    try {
      const file = await lstat(join(directory, name));
      return { name, size: file.isFile() ? file.size : null, state: file.isFile() ? 'ready' : 'not-file' };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }));
  return entries.filter(Boolean);
}

export async function releaseAssets({ repository, tag, token, apiUrl, request = fetch }) {
  if (!/^[-\w.]+\/[-\w.]+$/.test(repository ?? '')) throw new AuditError('Missing GitHub repository context.');
  if (typeof tag !== 'string' || !tag || /[\x00-\x20\x7f]/.test(tag) || ['.', '..'].includes(tag)) {
    throw new AuditError('Provide a valid GitHub Release tag.');
  }
  const api = (apiUrl || 'https://api.github.com').replace(/\/$/, '');
  const base = `${api}/repos/${repository}/releases`;
  async function read(url, context) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await request(url, {
      headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new AuditError(`GitHub could not read ${context} (HTTP ${response.status}).`);
    return response.json();
  }
  const release = await read(`${base}/tags/${encodeURIComponent(tag)}`, 'the release tag');
  if (!Number.isSafeInteger(release?.id) || release.id < 1) {
    throw new AuditError('GitHub returned an invalid release ID.');
  }
  const assets = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await read(`${base}/${release.id}/assets?per_page=100&page=${page}`, 'release assets');
    if (!Array.isArray(batch) || batch.some(asset =>
      typeof asset?.name !== 'string' || !Number.isSafeInteger(asset.size) || asset.size < 0 ||
      typeof asset.state !== 'string')) {
      throw new AuditError('GitHub returned invalid release asset metadata.');
    }
    assets.push(...batch);
    if (batch.length < 100) return assets;
  }
  throw new AuditError('The release asset list exceeded the pagination limit.');
}

export function checkAssets(rules, assets, source) {
  const readyState = source.type === 'directory' ? 'ready' : 'uploaded';
  const results = rules.map(rule => {
    const matches = assets.filter(asset => asset.name === rule.name);
    const asset = matches[0];
    let status = 'pass';
    if (matches.length === 0) status = 'missing';
    else if (matches.length > 1) status = 'duplicate';
    else if (asset.state !== readyState) {
      status = asset.state === 'not-file' ? 'not-file' : 'incomplete-upload';
    } else if (asset.size < rule.minBytes) status = 'too-small';
    else if (rule.maxBytes !== null && asset.size > rule.maxBytes) status = 'too-large';
    return { ...rule, status, bytes: matches.length === 1 ? asset.size : null };
  });
  return {
    schemaVersion: 1,
    source,
    status: results.every(asset => asset.status === 'pass') ? 'pass' : 'fail',
    assets: results,
  };
}

export function markdown(report) {
  return [
    '## Release asset check',
    '',
    `**${report.status === 'pass' ? 'Passed' : 'Failed'}** · ${report.assets.length} required file(s)`,
    '',
    '| Asset | Bytes | Minimum | Maximum | Result |',
    '| --- | ---: | ---: | ---: | --- |',
    ...report.assets.map(asset =>
      `| \`${asset.name}\` | ${asset.bytes ?? '—'} | ${asset.minBytes} | ${asset.maxBytes ?? '—'} | ${asset.status} |`),
    '',
  ].join('\n');
}
