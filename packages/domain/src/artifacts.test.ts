import { describe, expect, it } from 'vitest';

import { ARTIFACT_FRAME_POLICY, artifactFrame, isArtifactCollection, isArtifactDocumentId, isArtifactField, isArtifactName } from './artifacts';

describe('what an Artifact and its documents are named by', () => {
  it('names an Artifact in lowercase letters, digits, and hyphens', () => {
    expect(['visitor-log', 'a', 'log2', 'x'.repeat(64)].every(isArtifactName)).toBe(true);
    expect(['', 'Visitor', 'visitor log', '-log', 'log-', 'a--b', '来客', 'x'.repeat(65), '../etc'].some(isArtifactName)).toBe(false);
  });

  it('names a collection, a field by its path, and a document by any text without control characters', () => {
    expect(['visits', 'a', 'daily_log', 'log-2'].every(isArtifactCollection)).toBe(true);
    expect(['', 'Visits', '2024', '_x', 'a b', '来客'].some(isArtifactCollection)).toBe(false);
    expect(['status', 'owner.name', '_private', 'a1.b2.c3'].every(isArtifactField)).toBe(true);
    expect(['', 'a b', 'a..b', '.a', 'a.', '$.a', "a') OR 1=1 --", 'a[0]', '名前'].some(isArtifactField)).toBe(false);
    expect(['a', '2026-12-01', '来客 1', 'x'.repeat(128)].every(isArtifactDocumentId)).toBe(true);
    expect(['', ' a', 'a ', 'a\nb', 'a\u0000b', 'x'.repeat(129)].some(isArtifactDocumentId)).toBe(false);
  });
});

describe('the frame an Artifact’s page runs in', () => {
  it('is sandboxed away from the session, reaches no network, and loads no other address', () => {
    const directives = ARTIFACT_FRAME_POLICY.split('; ');

    expect(directives[0]).toBe('sandbox allow-scripts allow-forms allow-modals');
    expect(ARTIFACT_FRAME_POLICY).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/u);
    expect(directives).toContain("default-src 'none'");
    expect(directives).toContain("connect-src 'none'");
    expect(directives).toContain("frame-src 'none'");
    expect(directives).toContain("form-action 'none'");
    expect(directives).toContain('img-src data: blob:');
    // Nothing outside the page is loaded but from cdnjs, which Cloudflare serves.
    expect(ARTIFACT_FRAME_POLICY.match(/https?:\/\/[^\s;]+/gu)?.every((source) => source === 'https://cdnjs.cloudflare.com')).toBe(true);
  });

  it('carries the page as an attribute of a sandboxed frame, so nothing in the page closes it', () => {
    const framed = artifactFrame('<!doctype html><html><head><title>t</title></head><body>"><script>alert("&amp;")</script></body></html>');
    const srcdoc = /srcdoc="([^"]*)"/u.exec(framed)?.[1] ?? '';

    expect(framed).toContain('<iframe id="page" title="" sandbox="allow-scripts allow-forms allow-modals" srcdoc="');
    expect(srcdoc).toContain('&quot;><script>alert(&quot;&amp;amp;&quot;)</script>');
    expect(framed.match(/<iframe/gu)).toHaveLength(1);
  });

  it('defines orangeagent.db before any script of the page, inside its head when it has one', () => {
    const unescaped = (framed: string): string => (/srcdoc="([^"]*)"/u.exec(framed)?.[1] ?? '').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    const whole = unescaped(artifactFrame('<!DOCTYPE html><html lang="ja"><head><script>first()</script></head><body></body></html>'));
    const bare = unescaped(artifactFrame('<p>hello</p><script>first()</script>'));

    expect(whole.startsWith('<!DOCTYPE html><html lang="ja"><head><script>(() => {')).toBe(true);
    expect(whole.indexOf("'orangeagent'")).toBeLessThan(whole.indexOf('first()'));
    expect(bare.startsWith('<script>(() => {')).toBe(true);
    expect(bare.indexOf("'orangeagent'")).toBeLessThan(bare.indexOf('first()'));
  });
});
