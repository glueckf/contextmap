// Validation for settings JSON. Invalid JSON is an error and is never
// written. Unknown keys or odd types are warnings, because Claude Code adds
// settings often and we don't want to block a key we don't know yet.

import { KNOWN_SETTINGS } from '../claude-code.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Returns { error, warnings, data }. */
export function validateSettings(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { error: `This is not valid JSON: ${e.message}`, warnings: [] };
  }
  if (!isObj(data)) return { error: 'A settings file must be a JSON object, like { "model": "opus" }.', warnings: [] };

  const errors = [];
  const warnings = [];
  const p = data.permissions;
  if (p !== undefined) {
    if (!isObj(p)) errors.push('"permissions" must be an object.');
    else {
      for (const list of ['allow', 'ask', 'deny', 'additionalDirectories']) {
        if (p[list] !== undefined && !isStrList(p[list])) errors.push(`"permissions.${list}" must be a list of strings.`);
      }
    }
  }
  if (data.env !== undefined) {
    if (!isObj(data.env)) errors.push('"env" must be an object of NAME: "value" pairs.');
    else for (const [k, v] of Object.entries(data.env)) if (typeof v !== 'string') warnings.push(`env.${k} is not a string. Claude Code expects strings for environment variables.`);
  }
  if (data.hooks !== undefined && !isObj(data.hooks)) errors.push('"hooks" must be an object keyed by event name.');
  if (data.attribution !== undefined && data.attribution !== false && !isObj(data.attribution)) {
    errors.push('"attribution" must be false or an object like { "commit": "", "pr": "" }.');
  }
  if (data.enabledPlugins !== undefined && !isObj(data.enabledPlugins)) errors.push('"enabledPlugins" must be an object like { "name@marketplace": true }.');
  for (const key of Object.keys(data)) {
    if (key !== '$schema' && !KNOWN_SETTINGS.has(key)) warnings.push(`"${key}" is not a setting contextmap knows. It may be new, or a typo.`);
  }
  if (data.includeCoAuthoredBy !== undefined) warnings.push('"includeCoAuthoredBy" is deprecated. Use "attribution" instead.');
  return { error: errors.length ? errors.join(' ') : null, warnings, data };
}
