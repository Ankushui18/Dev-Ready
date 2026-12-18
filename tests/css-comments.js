'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// CSS comments are /* ... */. A JavaScript-style // token is never a CSS comment;
// after minification it can consume the next declaration. Ignore quoted values,
// existing block comments, and slash pairs inside unquoted url() values.
function lineCommentTokens(source) {
  const hits = [];
  let quote = '';
  let escaped = false;
  let blockComment = false;
  let unquotedUrl = false;
  let line = 1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '\n') line++;
    if (unquotedUrl) {
      if (ch === '\\') { i++; continue; }
      if (ch === ')') unquotedUrl = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    const urlStart = source.slice(i).match(/^url[ \t]*\(/i);
    if (urlStart) { unquotedUrl = true; i += urlStart[0].length - 1; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '/' && next === '/' && source[i - 1] !== ':') {
      hits.push({ line, column: i - source.lastIndexOf('\n', i - 1), token: source.slice(i, source.indexOf('\n', i) < 0 ? source.length : source.indexOf('\n', i)).trim() });
      i++;
    }
  }
  return hits;
}

function cssContexts(file, source) {
  if (file.endsWith('.css')) return [{ label: file, source, lineOffset: 0 }];
  const contexts = [];
  const styleTag = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  let match;
  while ((match = styleTag.exec(source))) {
    const openingLine = source.slice(0, match.index).split('\n').length;
    contexts.push({ label: file + ' <style>', source: match[1], lineOffset: openingLine });
  }
  return contexts;
}

function scanFiles(files) {
  const errors = [];
  for (const file of files) {
    const absolute = path.join(ROOT, file);
    if (!fs.existsSync(absolute)) { errors.push(file + ': expected CSS-bearing source file is missing'); continue; }
    const text = fs.readFileSync(absolute, 'utf8');
    const contexts = cssContexts(file, text);
    if (!file.endsWith('.css') && !contexts.length) errors.push(file + ': expected at least one embedded <style> block');
    for (const context of contexts) {
      for (const hit of lineCommentTokens(context.source)) {
        errors.push(context.label + ':' + (context.lineOffset + hit.line) + ':' + hit.column + ': invalid // token in CSS; use /* ... */');
      }
    }
  }
  return errors;
}

module.exports = function cssCommentCheck(record) {
  const files = [
    'web/src/styles.css',
    'devready-plugin/ui.html',
    'web/figma-bridge-plugin/ui.html'
  ];
  const errors = scanFiles(files);

  // Detector controls prove that the gate rejects the bug while allowing valid
  // block comments, quoted text, URL schemes, and JavaScript outside style tags.
  const controls = [];
  if (!lineCommentTokens('a { color: red; // bad\n color: blue; }').length) controls.push('failed to detect a // comment in CSS');
  if (lineCommentTokens('a { color: red; /* valid */ }').length) controls.push('flagged a valid block comment');
  if (lineCommentTokens('a { background: url(https://example.test/a); }').length) controls.push('flagged a URL scheme');
  if (lineCommentTokens('a { background: url(assets//icon.svg); }').length) controls.push('flagged a // path inside url()');
  if (lineCommentTokens('a::before { content: "// not a comment"; }').length) controls.push('flagged quoted text');
  const embeddedProbe = cssContexts('probe.html', '<script>const x = "// JS";</script><style>a { color: red; // bad\n}</style>');
  if (embeddedProbe.length !== 1 || !lineCommentTokens(embeddedProbe[0].source).length) controls.push('failed to find the invalid token inside an embedded <style> block');
  if (scanFiles([]).length) controls.push('empty scan unexpectedly reported an error');
  record('CSS syntax', 'CSS contexts contain no JavaScript-style line comments', errors);
  record('CSS syntax', 'the // detector rejects the defect and accepts legal CSS', controls);
};

module.exports.lineCommentTokens = lineCommentTokens;
