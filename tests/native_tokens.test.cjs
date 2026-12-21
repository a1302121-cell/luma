// 原生样式 token 与 design-tokens.css 的镜像一致性。
// LumaStyle.h 里每个带 `// --ds-xxx` 注释的常量都必须与 CSS 同名 token 同值：
// HEX 常量比颜色，小数常量比 rgba 的 alpha、px 的数值或纯数字。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const header = readFileSync(join(__dirname, '../Luma/LumaStyle.h'), 'utf8');
const css = readFileSync(join(__dirname, '../Luma/Web/design-tokens.css'), 'utf8');

const cssTokens = new Map();
for (const m of css.matchAll(/(--ds-[a-z0-9-]+)\s*:\s*([^;]+);/g)) cssTokens.set(m[1], m[2].trim());

const mirrored = [...header.matchAll(/^static const [A-Za-z0-9_]+ (Luma[A-Za-z0-9_]+) = ([0-9xa-fA-F.]+);\s*\/\/ (--ds-[a-z0-9-]+)/gm)]
  .map(m => ({ name: m[1], value: m[2], token: m[3] }));

const sameValue = (value, cssValue) => {
  if (value.startsWith('0x')) return cssValue.toLowerCase() === '#' + value.slice(2).toLowerCase();
  const n = Number(value);
  const rgba = cssValue.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) {
    const parts = rgba[1].split(',').map(s => Number(s.trim()));
    return Math.abs((parts[3] ?? 1) - n) < 1e-9;
  }
  return Math.abs(Number(cssValue.replace(/px$/, '')) - n) < 1e-9;
};

test('原生 token 都能在 design-tokens.css 找到同名定义', () => {
  const missing = mirrored.filter(t => !cssTokens.has(t.token)).map(t => `${t.name} -> ${t.token}`);
  assert.deepEqual(missing, []);
});

test('原生 token 与 CSS 值一致', () => {
  const wrong = mirrored
    .filter(t => cssTokens.has(t.token) && !sameValue(t.value, cssTokens.get(t.token)))
    .map(t => `${t.name}=${t.value} 但 ${t.token}=${cssTokens.get(t.token)}`);
  assert.deepEqual(wrong, []);
});

test('镜像数量没有因正则失效而归零', () => {
  assert.ok(mirrored.length >= 40, `只解析到 ${mirrored.length} 个镜像 token`);
});
